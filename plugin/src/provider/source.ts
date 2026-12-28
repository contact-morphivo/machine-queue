import { loopback, poll, second, timeout } from '../constants.ts'
import { cpuMonitor } from './cpu.ts'
import { order } from './order.ts'
import { command } from './control.ts'
import type { Update } from '../protocol.ts'
import { HttpQueue, ReadError, invalid, snapshot, stale, validChange, type Dashboard } from './http.ts'
import type { Peer } from './relay.ts'
import { t } from '../messages.ts'
import { cli, discover, inventory, linkJobs, machineName, ownName, remote, type Cli, type Inventory, type Target } from '../orca.ts'
import { localMachine, sameWaitingJob, stamp, type Change, type Machine, type Priority, type QueueSource, type Result, type Snapshot } from '../protocol.ts'
import { LocalService, panelRequest, settings, type Config, type Settings, type Overrides } from './service.ts'

const local: Target = {
  id: localMachine, name: machineName(process.platform), get label() { return t('local') },
  windows: process.platform === 'win32'
}

const configured = (machines: Settings['machines']) => Object.entries(machines).filter(([name]) => name !== local.name)

type Route = { target: Target; dashboard?: Dashboard; info?: Inventory }
type Endpoint = Pick<HttpQueue, 'read' | 'priority' | 'control'>

// Refresh Orca metadata much less often than queue state. A missing runtime must not
// prevent loopback reads, nor silently turn a failed paired write into a LAN write.
export class MachineQueues implements QueueSource {
  private shutdown = new AbortController()
  private service: LocalService
  private nextScan = 0
  private targets: Target[] = []
  private info = new Map<string, Inventory>()
  private routes = new Map<string, { endpoint: Endpoint; machine: Machine }>()
  private fallback = false
  private overrides: Overrides = {}
  private cpu: ReturnType<typeof cpuMonitor>
  private cores = new Map<string, number>()

  private config: Config
  private run: Cli
  private request: typeof fetch
  private now: () => number

  constructor(config: Config, log: (message: string) => void, options: {
    run?: Cli; request?: typeof fetch; now?: () => number
    cpu?: ReturnType<typeof cpuMonitor>
  } = {}) {
    this.config = config
    this.run = options.run ?? cli
    this.request = options.request ?? fetch
    this.now = options.now ?? Date.now
    this.cpu = options.cpu ?? cpuMonitor()
    this.service = new LocalService(config, log, undefined, this.now)
  }

  setPorts(ports: Overrides) {
    this.overrides = ports
    this.routes.clear()
  }

  localQueue(port = settings(this.config, this.overrides).port, api?: string, peer?: Peer) {
    return new HttpQueue(loopback, port, this.config.credential ? undefined : this.service,
      panelRequest(this.config, port, this.request), api, peer)
  }

  async localState(signal: AbortSignal) {
    return this.cpu(await this.localQueue().read(signal))
  }

  private async capacity(id: string) {
    // The full diagnostics sweep is expensive. Use it once per paired runtime, never as a heartbeat.
    if (!this.cores.has(id)) {
      this.cores.set(id, 0)
      const details = await this.run<{ host: { cpuCoreCount: number } }>(
        ['diagnostics', 'memory', '--environment', id], this.shutdown.signal).catch(() => null)
      const logical = details?.host.cpuCoreCount
      if (logical && Number.isInteger(logical) && logical > 0) this.cores.set(id, logical)
    }
    return this.cores.get(id)
  }

  private async enrich(target: Target, state: Snapshot) {
    if (target.id === 'local') return this.cpu(state)
    if (state.status.cpu || target.id.startsWith('fallback/')) return state
    const logical = await this.capacity(target.id)
    if (!logical) return state
    const status = { ...state.status, cpu: { logical } }
    return { ...state, status }
  }

  private async scan() {
    const { signal } = this.shutdown
    local.name = await ownName(this.run, signal)
    const found = await discover(this.run, signal, local.name).catch(() => null)
    // A peer whose plugin list went unanswered keeps the bridge it had in the last scan.
    const peers = found?.map(peer => peer.bridge !== undefined ? peer
      : { ...peer, bridge: this.targets.find(row => row.id === peer.id)?.bridge })
    // Keep known peers on a transient CLI failure, so an address never changes under a draft.
    if (peers || !this.targets.length) {
      this.targets = [...(peers ?? []), local]
      this.fallback = !peers?.length
    }
    await Promise.all(this.targets.map(async ({ id }) => {
      const info = await inventory(this.run, id, signal).catch(() => ({
        trees: [], workers: [], error: t('workersError')
      }))
      this.info.set(id, info)
    }))
    this.nextScan = this.now() + poll.inventory
    const info = this.info.get(local.id)
    if (this.config.credential && this.config.monitorDispatches && info && !info.error) {
      try {
        await this.localQueue().inventory(info.workers.map(w => w.dispatchId), info.ended ?? [], signal)
      } catch { /* An unknown assignment is advisory. Keep reading the queue. */ }
    }
  }

  private async routesFor({ port, peerPort, machines }: Settings): Promise<Route[]> {
    if (!this.fallback || this.config.credential) return this.targets.map(target => ({ target, info: this.info.get(target.id) }))

    // With no paired runtimes use the service's own two-machine aggregate. Accept only
    // names configured by the project. Its response is never a source of write addresses.
    const all = port === peerPort ? await this.localQueue(port).machines(this.shutdown.signal).catch(() => []) : []
    const routes: Route[] = []
    for (const [name, server] of Object.entries(machines)) {
      const dashboard = all.find(row => row.name === name)
      if (name === local.name) {
        routes.push({ target: local, info: this.info.get(local.id), dashboard })
        continue
      }
      const variable = this.config.hostVariables?.[name]
      const address = (variable && process.env[variable]) || server.host
      routes.push({ target: { id: 'fallback/' + name, name, label: address, windows: name === 'Windows',
        address }, dashboard })
    }
    return routes
  }

  private async pairedSnapshot(id: string, signal: AbortSignal) {
    const started = this.now()
    const budget = AbortSignal.any([signal, AbortSignal.timeout(timeout.remoteRead)])
    const read = () => remote<Snapshot>(this.run, id, 'queue.local', undefined, budget)
    try {
      return await read().catch(error => {
        const elapsed = this.now() - started
        // An older bridge may stop waiting at five seconds while the service
        // finishes and caches the result. Retry only a slow read within one budget.
        if (budget.aborted || elapsed < poll.panel || elapsed >= timeout.remoteRead) throw error
        return read()
      })
    } catch {
      const elapsed = this.now() - started
      throw new ReadError(elapsed >= timeout.remoteRead ? t('timedOut', timeout.remoteRead / second) :
        t('peerRead', Math.ceil(elapsed / second)))
    }
  }

  private async endpoint(target: Target, { port, machines }: Settings): Promise<Endpoint> {
    const { id } = target
    if (id === local.id) return this.localQueue(port)
    if (target.bridge) return {
      read: async signal => snapshot(await this.pairedSnapshot(id, signal)),
      control: (change, signal) => remote<Result>(this.run, id, 'queue.localControl', change, signal),
      priority: (change, signal) => remote<Result>(this.run, id, 'queue.localPriority', change, signal)
    }
    // The relay needs no address from Orca, so an unresolved host name does not hide the peer.
    if (this.config.credential) throw new ReadError(t('noHost'))
    // The peer service admits only mutual TLS with a key this worker never holds.
    // Names and addresses are spoofable, so never talk to the peer directly: the local service
    // relays reads and edits to its one configured peer and proves the key for us.
    // Only a host that answered without the bridge has no queue. One that did not answer is busy.
    if (this.relayed(target, machines)) return this.localQueue(port, '/api/peer/')
    const refusal = t(target.bridge === undefined ? 'noPeer' : 'noQueue')
    if (!target.address || configured(machines).length !== 1) throw new ReadError(refusal)
    // A router may have moved the peer. The service proves by certificate where its peer answers.
    return this.localQueue(port, '/api/peer/', { address: target.address, refusal })
  }

  // The relay reaches only the service's one configured peer, so a card may show its data only when
  // that runtime is the peer. Orca's endpoint address identifies it. A name derived from the operating
  // system identifies nothing: two Windows runtimes share it. Only when Orca gives no address may the
  // single paired runtime stand for the single configured peer.
  private relayed(target: Target, machines: Settings['machines']) {
    const peers = configured(machines)
    if (target.id === local.id || peers.length !== 1) return false
    const [[name, server]] = peers
    if (target.address) {
      const variable = this.config.hostVariables?.[name]
      const known = [server.host, server.fallback, variable && process.env[variable]]
      return known.some(address => address?.toLowerCase() === target.address!.toLowerCase())
    }
    const paired = this.targets.filter(row => row.id !== local.id)
    return paired.length === 1 && paired[0].id === target.id
  }

  async read(refresh: boolean) {
    if (refresh || this.now() >= this.nextScan) await this.scan()
    const options = settings(this.config, this.overrides)
    const routes = await this.routesFor(options)
    const next = new Map<string, { endpoint: Endpoint; machine: Machine }>()
    const machines = await Promise.all(routes.map(async ({ target, info, dashboard }) => {
      // Without the Orca bridge the local service relays over mutual TLS.
      const via = target.bridge ? 'Orca' : target.id.startsWith('fallback/') ? 'TLS' : 'Orca · TLS'
      const machine: Machine = {
        ...(target.id !== 'local' && !target.id.startsWith('fallback/') && { peerName: target.label }),
        id: target.id, name: target.name, detail: `${target.label} · ${via}` +
          (target.bridge ? '' : ` :${target.id === 'local' ? options.port : options.peerPort}`),
        snapshot: null, workers: info?.workers ?? [], worktrees: {},
        ...(info?.error && { workersError: info.error })
      }
      try {
        const endpoint = await this.endpoint(target, options)
        if (dashboard && !dashboard.reachable) {
          machine.error = dashboard.reachable === null ? t('connecting') : t('noPeer')
        } else {
          const state = dashboard?.snapshot ? snapshot(dashboard.snapshot) : await endpoint.read(this.shutdown.signal)
          const { running, waiting } = state.jobs
          machine.worktrees = linkJobs([...running, ...waiting], info?.trees ?? [], target.windows)
          const measured = await this.enrich(target, state)
          machine.snapshot = await order(this.config.admission, measured, this.shutdown.signal)
          next.set(target.id, { endpoint, machine })
        }
      } catch (error) {
        machine.error = error instanceof ReadError ? error.message : t('unavailable')
      }
      return machine
    }))
    this.routes = next
    return machines
  }

  async priority(request: Priority, signal: AbortSignal) {
    const route = this.routes.get(request?.machine)
    if (!route || !validChange(request) || !sameWaitingJob(route.machine.snapshot, request)) return invalid(stale())
    const { ticket, priority, previous, since, pid } = request
    const state = route.machine.snapshot!
    const change: Change = { ticket, priority, previous, since, pid, ...stamp(state, state.jobs.waiting.find(j => j.ticket === ticket)) }
    return route.endpoint.priority(change, signal)
  }

  async control(request: Update, signal: AbortSignal) {
    const route = this.routes.get(request?.machine)
    if (!route || !command(route.machine.snapshot, request.change)) return invalid(t('editConflict'))
    return route.endpoint.control(request.change, signal)
  }

  close() {
    this.shutdown.abort()
    this.service.close()
  }
}

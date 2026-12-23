import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { limits, timeout as deadline } from './constants.ts'
import type { Job, Worker } from './protocol.ts'
import { t } from './messages.ts'

const key = 'local.machine-queue'
export type Cli = <T>(args: string[], signal?: AbortSignal, timeout?: number) => Promise<T>

// A desktop worker may start outside a login shell. Prefer its own bundled CLI.
function executable() {
  const { resourcesPath } = process as NodeJS.Process & { resourcesPath?: string }
  const name = process.platform === 'win32' ? 'orca.exe' : 'orca'
  const bundled = resourcesPath && join(resourcesPath, 'bin', name)
  return process.env.ORCA_CLI_COMMAND || (bundled && existsSync(bundled) ? bundled :
    process.platform === 'linux' ? 'orca-ide' : name)
}

export const cli: Cli = async (args, signal, timeout = deadline.cli) => {
  const { stdout } = await promisify(execFile)(executable(), [...args, '--json'], {
    signal, timeout, windowsHide: true, maxBuffer: limits.cliBytes
  })
  const reply = JSON.parse(stdout)
  if (!reply.ok) throw new Error(reply.error?.code)
  return reply.result
}

export function openPanel(run: Cli, signal: AbortSignal) {
  // Host API 1.10 has no panels.open. Only this fixed command opens the sidebar.
  return run(['plugin', 'open', key, '--panel', 'queue', '--environment', 'local'], signal)
}

export function remote<T>(run: Cli, id: string, method: 'queue.local' | 'queue.localPriority' | 'queue.localControl',
                          data?: unknown, signal?: AbortSignal) {
  const timeout = data ? deadline.remoteWrite : deadline.remoteRead
  const args = ['plugin', 'dev', 'request', key, method, '--timeout-ms', String(timeout), '--environment', id]
  if (data) args.push('--data', JSON.stringify(data))
  return run<{ result: T }>(args, signal, timeout).then(reply => reply.result)
}

type Environment = {
  id: string
  name: string
  preferredEndpointId?: string
  endpoints: { id: string; kind: string; endpoint: string }[]
}

export type Target = {
  id: string
  name: string
  label: string
  address?: string
  bridge?: boolean
  windows: boolean
}

/** One name per machine on every computer: "Mac" for macOS, otherwise the name Orca reports for the host. */
export function machineName(platform: string, reported?: string) {
  if (platform === 'darwin') return 'Mac'
  return reported?.trim() || (platform === 'win32' ? 'Windows' : t('fallback'))
}

/** This computer's own name, from the same Orca source as every peer's. An answer about another
 * platform cannot describe this host and leaves the platform's default. */
export async function ownName(run: Cli, signal: AbortSignal, platform = process.platform) {
  const host = await run<{ platform: string; machineName: string }>(['host', 'name'], signal).catch(() => null)
  return machineName(platform, host?.platform === platform ? host.machineName : undefined)
}

function addressOf(env: Environment) {
  const endpoint = env.endpoints.find(e => e.id === env.preferredEndpointId) ?? env.endpoints[0]
  if (endpoint?.kind !== 'websocket') return
  const url = new URL(endpoint.endpoint)
  // Never send a peer's ticket to this computer through a loopback tunnel.
  if (!['ws:', 'wss:'].includes(url.protocol) || /^(localhost\.?|127\.|\[::1\]|0\.0\.0\.0)/i.test(url.hostname)) return
  return url.hostname
}

export async function discover(run: Cli, signal: AbortSignal, own = machineName(process.platform)): Promise<Target[]> {
  // environment list contains paired runtimes, not every saved (possibly disconnected) SSH alias.
  const { environments } = await run<{ environments: Environment[] }>(['environment', 'list'], signal)
  const peers = await Promise.all(environments.map(async env => {
    const where = ['--environment', env.id]
    const [host, plugins] = await Promise.all([
      run<{ platform: string; machineName: string }>(['host', 'name', ...where], signal).catch(() => null),
      run<{ plugins: { pluginKey: string; isDev: boolean; status: string }[] }>(
        ['plugin', 'list', ...where], signal).catch(() => null)
    ])
    // An unanswered plugin list leaves the bridge unknown: a busy host is not a host without a queue.
    const bridge = plugins ? plugins.plugins.some(p => p.pluginKey === key && p.isDev &&
      (p.status === 'running' || p.status === 'idle')) : undefined
    const name = host ? machineName(host.platform, host.machineName) : env.name
    return { id: env.id, name, label: env.name, windows: host?.platform === 'win32',
      address: host && !bridge ? addressOf(env) : undefined, bridge }
  }))
  return peers.map(peer => peers.some(other => other !== peer && other.name === peer.name) ||
    peer.name === own ? { ...peer, name: peer.label } : peer)
}

type Worktree = {
  id: string; path: string; displayName?: string; branch?: string | null
  hostId: string | null; instanceId?: string
}
type Dispatch = {
  workspace?: string; terminal?: string; host: string; dispatchId: string; taskId: string
  agent?: string; liveness?: string; state: string; outcome?: string
}
export type Inventory = { trees: Worktree[]; workers: Worker[]; ended?: string[]; error?: string }

function endedAssignments(rows: Dispatch[], workers: Worker[]) {
  const live = new Set(workers.map(w => w.dispatchId))
  const terminal = ['succeeded', 'failed', 'stopped']
  const ids = rows.filter(w => w.host === 'local' && !live.has(w.dispatchId) &&
    (terminal.includes(w.state) || terminal.includes(w.outcome ?? ''))).map(w => w.dispatchId)
  return [...new Set(ids)]
}

async function dispatches(run: Cli, id: string, state: string, signal: AbortSignal) {
  const rows: Dispatch[] = []
  let cursor: string | undefined
  do {
    const args = ['orchestration', 'worker-list', '--terminal-state', state, '--environment', id]
    if (cursor) args.push('--cursor', cursor)
    const page: { workers: Dispatch[]; nextCursor?: string } = await run(args, signal)
    rows.push(...page.workers)
    cursor = page.nextCursor
  } while (cursor && !signal.aborted)
  return rows
}

export function listWorktrees(run: Cli, id: string, signal: AbortSignal) {
  return run<{ worktrees: Worktree[]; truncated: boolean }>(
    ['worktree', 'list', '--limit', String(limits.worktrees), '--environment', id], signal)
}

export async function inventory(run: Cli, id: string, signal: AbortSignal): Promise<Inventory> {
  const [list, active, retained] = await Promise.all([
    listWorktrees(run, id, signal),
    dispatches(run, id, 'active', signal),
    // A live structured chat can own a retained terminal.
    dispatches(run, id, 'retained', signal)
  ])
  const trees = list.worktrees.filter(t => t.hostId === 'local' || !t.hostId)
  const workers: Worker[] = []
  for (const w of [...active, ...retained]) {
    const tree = trees.find(t => t.id === w.workspace)
    if (!tree || w.host !== 'local' || w.liveness !== 'live' ||
        (w.outcome && w.outcome !== 'in_progress') || ['succeeded', 'failed', 'stopped'].includes(w.state)) continue
    workers.push({ path: tree.path, workspace: tree.id, ...(w.terminal && { terminal: w.terminal }),
      ...(tree.displayName && { workspaceName: tree.displayName }), branch: branch(tree.branch), dispatchId: w.dispatchId,
      agent: w.agent || 'Worker', taskId: w.taskId })
  }
  const ended = endedAssignments([...active, ...retained], workers)
  return { trees, workers, ...(ended.length && { ended }), ...(list.truncated && { error: t('truncated') }) }
}

const branch = (value?: string | null) => value?.replace(/^refs\/heads\//, '') ?? ''

export function linkJobs(jobs: Job[], trees: Worktree[], windows: boolean) {
  const paths: Record<number, string> = {}
  function normalize(value: string) {
    const path = value.replace(/\\/g, '/').replace(/\/+$/, '')
    return windows ? path.toLowerCase() : path
  }
  for (const job of jobs) {
    if (!job.worktree) continue
    const name = normalize(job.worktree)
    const matches = trees.filter(t => {
      const path = normalize(t.path)
      if (name !== (name.includes('/') ? path : path.split('/').pop())) return false
      return !job.branch || job.branch === 'HEAD' || !t.branch || branch(t.branch) === branch(job.branch)
    })
    // The current service often returns only a basename. Never guess its parent directory.
    if (matches.length === 1) paths[job.ticket] = matches[0].path
  }
  return paths
}

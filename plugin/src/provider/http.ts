import { sameWaitingJob, validPriority, type Change, type Control, type Edge, type Job, type Problem, type Result,
  type Snapshot } from '../protocol.ts'
import { command, validDetails, validExtras } from './control.ts'
import { complete } from './order.ts'
import { refused, type Peer } from './relay.ts'
import { httpStatus, limits, second, timeout } from '../constants.ts'
import { t } from '../messages.ts'
import { annotate } from '../assignments.ts'

export class ReadError extends Error {}
import { validProgress } from '../progress.ts'
import type { LocalService } from './service.ts'

export type Dashboard = {
  name: string
  reachable: boolean | null
  snapshot: Snapshot | null
}

const positive = (value: number) => Number.isSafeInteger(value) && value > 0
const absent = (value: unknown) => value === null || value === undefined
const amount = (value: unknown) => absent(value) || (typeof value === 'number' && Number.isFinite(value) && value >= 0)
const string = (value: unknown) => absent(value) || typeof value === 'string'
const flag = (value: unknown) => absent(value) || typeof value === 'boolean'
// Every field the panel reads or links on has its declared type, so one bad row cannot break a poll.
const validShape = (job: Job) => (absent(job.pid) || Number.isSafeInteger(job.pid)) && flag(job.alive) &&
  (absent(job.priority) || Number.isSafeInteger(job.priority)) && [job.cores, job.mem_gb, job.gpu_slots].every(amount) &&
  flag(job.exclusive) && [job.worktree, job.branch, job.dispatchId, job.state].every(string)
const validJob = (job: Job) => !!job && positive(job.ticket) && validShape(job) && validDetails(job) &&
  typeof job.label === 'string' && typeof job.why === 'string' && tickets(job.waits_for) && Number.isFinite(job.since) &&
  (job.progress == null || validProgress(job.progress)) &&
  (job.estimate_seconds == null || positive(job.estimate_seconds)) &&
  (job.history_seconds == null || positive(job.history_seconds))

// Ticket numbers end up in panel selectors, so every one must be a plain positive integer.
const tickets = (list: unknown) => Array.isArray(list) && list.every(positive)
const validProblem = (problem: Problem) => typeof problem?.type === 'string' && tickets(problem.tickets)
const validEdge = (edge: Edge) => positive(edge?.from) && positive(edge.to) && typeof edge.kind === 'string'

function validateSnapshot(data: Snapshot) {
  if (!data?.status || !Number.isFinite(data.status.sampled_at) ||
      !data.jobs?.running?.every(validJob) || !data.jobs.waiting?.every(validJob) ||
      !Array.isArray(data.problems) || !data.problems.every(validProblem) ||
      !Array.isArray(data.graph?.edges) || !data.graph.edges.every(validEdge) ||
      !Array.isArray(data.graph.cycles) || !data.graph.cycles.every(tickets) || !validExtras(data)) {
    throw new ReadError(t('invalidResponse'))
  }
}

export function snapshot(data: Snapshot): Snapshot {
  validateSnapshot(data)
  const { status, jobs, problems, graph: { edges, cycles } } = data
  const annotated = status.instance ? jobs : { running: jobs.running.map(annotate), waiting: jobs.waiting.map(annotate) }
  const { history, reviews, projected } = data
  const links = edges.map(edge => edge.kind === 'logical' ? { ...edge, kind: 'logiczna' } : edge)
  return { status, jobs: annotated, problems, graph: { edges: links, cycles }, ...(history && { history }),
    ...(reviews && { reviews }), ...(projected?.length && complete(projected, jobs.waiting) && { projected }) }
}

/** The body as JSON, refused once it passes `limit` bytes, before the whole of it is held. */
export async function boundedJson(response: Response, limit = limits.httpBytes): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > limit) throw new ReadError(t('tooLarge'))
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body?.getReader()
  for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
    size += part.value.byteLength
    if (size > limit) {
      await reader!.cancel()
      throw new ReadError(t('tooLarge'))
    }
    chunks.push(part.value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ReadError(t('invalidResponse'))
  }
}

export const invalid = (message: string): Result => ({ ok: false, message })

export function validChange(change: Change) {
  const pending = change?.pid === 0 && !!change.instance && positive(change.revision!)
  return change && positive(change.ticket) && (pending || positive(change.pid)) && positive(change.since) &&
    validPriority(change.priority) && validPriority(change.previous) && change.priority !== change.previous
}

export const stale = () => t('stale')

export class HttpQueue {
  private url: string
  private port: number
  private service?: Pick<LocalService, 'update' | 'start'>
  private request: typeof fetch
  private api: string
  private peer?: Peer

  // `api` is '/api/' for a queue's own service or '/api/peer/' for the loopback relay to its peer.
  // With `peer` a reply counts only when the service verified its peer at that address.
  constructor(host: string, port: number, service?: Pick<LocalService, 'update' | 'start'>,
              request: typeof fetch = fetch, api = '/api/', peer?: Peer) {
    this.url = `http://${host}:${port}`
    this.port = port
    this.service = service
    this.request = request
    this.api = api
    this.peer = peer
  }

  private async get(path: string, signal: AbortSignal) {
    this.service?.update(this.port)
    let response: Response
    try {
      response = await this.request(this.url + path, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout.http)]), redirect: 'error'
      })
    } catch (error) {
      if (!signal.aborted && (error as { cause?: { code: string } }).cause?.code === 'ECONNREFUSED') {
        this.service?.start(this.port)
      }
      const code = (error as { cause?: { code: string } }).cause?.code
      if (error instanceof Error && error.name === 'TimeoutError') throw new ReadError(t('timedOut', timeout.http / second))
      throw new ReadError(t('offline') + (code ? ' · ' + code : ''))
    }
    const refusal = refused(response, this.peer)
    if (refusal) {
      // Release the connection. The body of an error or of another machine is never read.
      await response.body?.cancel().catch(() => undefined)
      throw new ReadError(refusal)
    }
    return boundedJson(response) as Promise<never>
  }

  async machines(signal: AbortSignal): Promise<Dashboard[]> {
    const data = await this.get('/api/machines', signal)
    if (!Array.isArray(data)) throw new ReadError(t('noList'))
    return data
  }

  async read(signal: AbortSignal): Promise<Snapshot> {
    return snapshot(await this.get(this.api + 'snapshot', signal))
  }

  inventory(active: string[], ended: string[], signal: AbortSignal) {
    return this.post('inventory', { active, ended }, signal)
  }

  async priority(change: Change, signal: AbortSignal): Promise<Result> {
    if (!validChange(change)) return invalid(t('badChange'))
    // The local dashboard may still show the previous remote poll. Verify at the destination.
    const current = await this.read(signal)
    if (!sameWaitingJob(current, change)) return invalid(stale())
    const { ticket, priority } = change
    return this.post('priority', { ticket, priority, ...(current.status.mode && { previous: change.previous }),
      ...(change.revision && { revision: change.revision }) }, signal)
  }

  async control(change: Control, signal: AbortSignal): Promise<Result> {
    const payload = command(await this.read(signal), change)
    if (!payload) return invalid(t('editConflict'))
    return this.post(change.action, payload, signal)
  }

  private async post(action: string, payload: object, signal: AbortSignal): Promise<Result> {
    const response = await this.request(this.url + this.api + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout.post)])
    })
    // Only the status matters. Release the connection without reading the body.
    await response.body?.cancel().catch(() => undefined)
    switch (response.status) {
      case httpStatus.changed: return { ok: true }
      case httpStatus.conflict: return invalid(action === 'priority' ? stale() : t('editConflict'))
      case httpStatus.forbidden: return invalid(t('forbidden'))
      case httpStatus.invalid: return invalid(t('rejected'))
      default: return invalid(`HTTP ${response.status} · ${t('uncertain')}`)
    }
  }
}

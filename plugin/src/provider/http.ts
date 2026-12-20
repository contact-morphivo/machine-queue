import { sameWaitingJob, validPriority, type Change, type Control, type Job, type Result, type Snapshot } from '../protocol.ts'
import { command, validDetails, validExtras } from './control.ts'
import { complete } from './order.ts'
import { httpStatus, second, timeout } from '../constants.ts'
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
const validJob = (job: Job) => positive(job.ticket) && validDetails(job) && typeof job.label === 'string' &&
  typeof job.why === 'string' && Array.isArray(job.waits_for) && Number.isFinite(job.since) &&
  (job.progress == null || validProgress(job.progress)) &&
  (job.estimate_seconds == null || positive(job.estimate_seconds)) &&
  (job.history_seconds == null || positive(job.history_seconds))

function fromService(job: Job) {
  // Older services exposed the built-in manual window as a class only.
  return annotate(!job.project_id && job.class === 'window' && job.window === undefined ? { ...job, window: true } : job)
}

function validateSnapshot(data: Snapshot) {
  if (!data?.status || !Number.isFinite(data.status.sampled_at) ||
      !data.jobs?.running?.every(validJob) || !data.jobs.waiting?.every(validJob) ||
      !Array.isArray(data.problems) || !data.problems.every(p => Array.isArray(p.tickets)) ||
      !Array.isArray(data.graph?.edges) || !Array.isArray(data.graph.cycles) || !validExtras(data)) {
    throw new ReadError(t('invalidResponse'))
  }
}

export function snapshot(data: Snapshot): Snapshot {
  validateSnapshot(data)
  const { status, jobs, problems, graph: { edges, cycles } } = data
  const annotated = status.instance ? jobs : { running: jobs.running.map(fromService), waiting: jobs.waiting.map(fromService) }
  const { history, reviews, projected } = data
  const links = edges.map(edge => edge.kind === 'logical' ? { ...edge, kind: 'logiczna' } : edge)
  return { status, jobs: annotated, problems, graph: { edges: links, cycles }, ...(history && { history }),
    ...(reviews && { reviews }), ...(projected?.length && complete(projected, jobs.waiting) && { projected }) }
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

  constructor(host: string, port: number, service?: Pick<LocalService, 'update' | 'start'>,
              request: typeof fetch = fetch) {
    this.url = `http://${host}:${port}`
    this.port = port
    this.service = service
    this.request = request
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
    if (!response.ok) throw new ReadError(`HTTP ${response.status}`)
    return response.json()
  }

  async machines(signal: AbortSignal): Promise<Dashboard[]> {
    const data = await this.get('/api/machines', signal)
    if (!Array.isArray(data)) throw new ReadError(t('noList'))
    return data
  }

  async read(signal: AbortSignal): Promise<Snapshot> {
    return snapshot(await this.get('/api/snapshot', signal))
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
    const response = await this.request(this.url + '/api/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout.post)])
    })
    switch (response.status) {
      case httpStatus.changed: return { ok: true }
      case httpStatus.conflict: return invalid(action === 'priority' ? stale() : t('editConflict'))
      case httpStatus.forbidden: return invalid(t('forbidden'))
      case httpStatus.invalid: return invalid(t('rejected'))
      default: return invalid(`HTTP ${response.status} · ${t('uncertain')}`)
    }
  }
}

import type { Job, Snapshot } from '../protocol.ts'
import { t } from '../messages.ts'
import { grouped } from './groups.ts'

export function runtime(job: Job, elapsed: number) {
  if (job.estimate_seconds) {
    const author = job.estimate_author
    const basis = typeof author === 'string' && author.trim() ? t('estimatedBy', author) : t('declared')
    return { seconds: job.estimate_seconds, basis }
  }
  if (job.progress?.done && elapsed > 0) {
    const { done, total } = job.progress
    return { seconds: Math.ceil(elapsed * total / done), basis: t('measured') }
  }
  if (job.history_seconds) return { seconds: job.history_seconds,
    basis: job.history_samples ? t('typicalCount', job.history_samples) : t('typical') }
}

function row(job: Job, running: boolean, sample: number) {
  const elapsed = Math.max(0, sample - job.since)
  const estimate = runtime(job, running ? elapsed : 0)
  const duration = estimate && estimate.seconds - (running ? Math.max(0, sample - (job.attempt_since ?? job.since)) : 0)
  return { job, running, elapsed, estimate, duration, start: undefined as number | undefined, end: undefined as number | undefined }
}

type Row = ReturnType<typeof row>

// Longest known dependency path. A running parent already includes its child's time.
function project(rows: Row[], resolved: number[] = []) {
  const pending = new Map(rows.map(r => [r.job.ticket, r]))
  const ends = new Map(resolved.map(ticket => [ticket, 0]))
  // A drawing convention for future bars in provider order, never a new priority or wait edge.
  let lastProjected = 0
  let exclusiveUntil = 0
  while (pending.size) {
    const before = pending.size
    for (const [ticket, item] of pending) {
      const { job, running, duration } = item
      if (!running && job.why && !job.waits_for.length) continue
      if (!job.waits_for.every(n => ends.has(n))) continue
      const ready = Math.max(0, ...job.waits_for.map(n => ends.get(n)!))
      item.start = running ? 0 : Math.max(ready, job.exclusive ? lastProjected : exclusiveUntil)
      if (duration === undefined || duration <= 0) continue
      item.end = Math.max(ready, item.start + duration)
      if (!running) {
        lastProjected = Math.max(lastProjected, item.end)
        if (job.exclusive) exclusiveUntil = item.end
      }
      ends.set(ticket, item.end)
      pending.delete(ticket)
    }
    if (before === pending.size) return
  }
  return Math.max(0, ...ends.values())
}

function offsets(rows: Row[], tickets: number[]) {
  let relative: number | undefined = 0
  for (const r of rows.filter(row => !row.running)) {
    const { relative_start_seconds: start, relative_end_seconds: end } = r.job
    if (start == null || end == null || end <= start) {
      relative = undefined
      continue
    }
    r.start = start
    r.end = end
    if (relative !== undefined) relative = Math.max(relative, end)
  }
  return { seconds: undefined, rows, after: tickets.map(n => '#' + n).join(', '), relative }
}

function fromHost(s: Snapshot, rows: Row[]) {
  if (s.status.relative_after?.length) return offsets(rows, s.status.relative_after)
  const now = s.status.sampled_at
  let complete = s.status.forecast_seconds != null
  for (const r of rows) {
    const { estimated_start: start, estimated_end: end } = r.job
    if (start == null || end == null || end <= Math.max(start, now)) {
      complete = false
      continue
    }
    r.start = Math.max(0, start - now)
    r.end = end - now
  }
  const finish = s.status.forecast_end
  const seconds = complete ? countdown(finish, now, rows) : undefined
  return { seconds, rows, after: '', relative: undefined }
}

function countdown(finish: number | null | undefined, now: number, rows: Row[]) {
  if (finish === undefined) return Math.max(0, ...rows.map(r => r.end!))
  return finish === null ? undefined : Math.max(0, finish - now)
}

function activeGroup(active: Row[]) {
  const ids = new Set(active.map(r => r.job.ticket))
  const closed = active.every(r => r.job.waits_for.every(ticket => ids.has(ticket)))
  const owners = active.filter(r => !r.job.parent || !ids.has(r.job.parent))
  return { closed, owners, tickets: [...ids] }
}

// A provider may know a start even if one missing duration prevents a complete plan.
// Only reorder the timeline. Keep the current blocker graph and the source order for ties.
function timelineJobs(s: Snapshot) {
  if (s.projected?.length) return grouped(s).jobs
  if (!s.status.mode || s.status.paused || s.graph.cycles.length) return s.jobs
  const field = s.status.relative_after?.length ? 'relative_start_seconds' : 'estimated_start'
  const start = (j: Job) => j[field] ?? Number.MAX_SAFE_INTEGER
  return { running: s.jobs.running, waiting: [...s.jobs.waiting].sort((a, b) => start(a) - start(b)) }
}

export function forecast(s: Snapshot) {
  const { sampled_at, paused } = s.status
  const { running, waiting } = timelineJobs(s)
  const rows = [...running.filter(j => j.alive).map(j => row(j, true, sampled_at)),
    ...waiting.filter(j => j.alive).map(j => row(j, false, sampled_at))]
  if (s.status.mode || rows.some(r => r.job.project_id)) return fromHost(s, rows)
  const active = rows.filter(r => r.running)
  const pending = rows.filter(r => !r.running)
  const blocked = paused || s.graph.cycles.length > 0
  // When the current finish is unknown, change the origin instead of inventing a finish time.
  const group = activeGroup(active)
  const shift = !blocked && group.closed && group.owners.length > 0 &&
    active.some(r => (r.duration ?? 0) <= 0) && pending.some(r => r.duration)
  const after = shift ? group.owners.map(r => '#' + r.job.ticket).join(', ') : ''
  const relative = shift ? project(pending, group.tickets) : undefined
  const seconds = blocked || shift ? undefined : project(rows)
  return { seconds, rows, after, relative }
}

import { history, stageLimit } from './constants.ts'
import { t } from './messages.ts'
import type { Entry, Job, Lookup, Progress, Report, Result, Seen, Snapshot, Suggestion, Workload } from './protocol.ts'

type Hint = Pick<Job, 'progress' | 'estimate_seconds' | 'dispatchId'>
type Observation = Workload & Pick<Job, 'since'>
type Durations = Map<string, number[]>
const group = (job: Workload) => JSON.stringify([job.project_id, job.class, job.profile])
const key = (job: Job) => job.ticket + '/' + job.pid
const positive = (n: number) => Number.isSafeInteger(n) && n > 0

export function validProgress(p: Progress) {
  return !!p && positive(p.total) && Number.isSafeInteger(p.done) && p.done >= 0 && p.done <= p.total &&
    (p.stage === undefined || (typeof p.stage === 'string' && p.stage.length <= stageLimit))
}

function eligible(s: Snapshot | null, report: Report) {
  if (!s || !positive(report?.ticket)) return
  const jobs = report.progress ? s.jobs.running : [...s.jobs.running, ...s.jobs.waiting]
  return jobs.find(j => j.alive && j.ticket === report.ticket && (report.pid === undefined || j.pid === report.pid))
}

function learn(times: Durations, job: Workload, duration: number) {
  if (duration <= 0) return
  const id = group(job)
  const values = times.get(id) ?? []
  times.set(id, [...values, duration].slice(-history.keep))
  if (times.size > history.classes) times.delete(times.keys().next().value!)
}

export function median(values: readonly number[]) {
  if (!values.length) throw new RangeError('A median requires at least one observation')
  const sorted = [...values].sort((a, b) => a - b)
  const half = sorted.length / 2
  return (sorted[Math.ceil(half) - 1] + sorted[Math.floor(half)]) / 2
}

function statistics(recorded: boolean, values: number[] = []): Suggestion | null {
  if (values.length < history.minimum) return null
  const seconds = Math.round(median(values))
  return { seconds, samples: values.length, min: Math.min(...values), max: Math.max(...values),
    source: recorded ? 'completed' : 'observed' }
}

function completed(times: Durations, entries: Entry[]) {
  // A poll repeats the whole window. Rebuild, so a record contributes at most once.
  times.clear()
  for (const job of [...entries].sort((a, b) => a.ended_at - b.ended_at)) {
    if (job.outcome === 'succeeded' && job.attempt === 1) learn(times, job, job.runtime_seconds)
  }
}

function validate(job: Job, hint: Hint, report: Report) {
  const { dispatchId, pid, estimate_seconds: seconds, progress } = report
  if (seconds === undefined && !progress && !dispatchId) return t('noProgress')
  const owner = job.dispatchId ?? hint.dispatchId
  if (dispatchId && (pid !== job.pid || (owner && owner !== dispatchId))) return t('staleWorker')
  if (seconds != null && !positive(seconds)) return t('badSeconds')
  if (progress !== undefined && !validProgress(progress)) return t('badProgress')
}

// Keep only the last sample, never fabricate a finish time, a result or an exit code.
function recentRuns() {
  let running: Seen[] = []
  let past: Seen[] = []
  return (s: Snapshot) => {
    const listed = new Set([...s.jobs.running, ...s.jobs.waiting].map(key))
    past = [...running, ...past].filter(item => !listed.has(item.id)).slice(0, history.recent)
    const missing = new Set(s.jobs.running.filter(job => !job.alive).map(key))
    const current = s.jobs.running.filter(job => job.alive).map(job => {
      const { ticket, label, display_name, description, since, estimate_seconds } = job
      return { id: key(job), ticket, label, since, last_seen: s.status.sampled_at,
        ...(display_name && { display_name }), ...(description && { description }),
        ...(estimate_seconds && { estimate_seconds }) }
    })
    running = [...current, ...running.filter(item => missing.has(item.id))]
    return past
  }
}

function observations() {
  let previous = new Map<string, Observation>()
  let last = 0
  const times: Durations = new Map()
  const hints = new Map<string, Hint>()
  const recent = recentRuns()
  let recorded = false
  const suggest = (job: Workload) => statistics(recorded, times.get(group(job)))

  function enrich(job: Job) {
    const typical = suggest(job)
    return { ...job, ...(typical && { history_seconds: typical.seconds, history_samples: typical.samples }),
      ...hints.get(key(job)) }
  }

  function observeLegacy(s: Snapshot, live: Set<string>) {
    const at = s.status.sampled_at
    const { running } = s.jobs
    if (!s.status.paused && at >= last && at - last <= history.maxGap) {
      for (const [id, job] of previous) {
        if (!live.has(id) && !running.some(j => key(j) === id)) learn(times, job, at - job.since)
      }
    }
    last = at
    previous = new Map()
    if (!s.status.paused) {
      for (const j of running) {
        if (j.alive && !j.waits_for.length) previous.set(key(j), { class: j.class, since: j.since,
          project_id: j.project_id, profile: j.profile })
      }
    }
  }

  function observe(s: Snapshot): Snapshot {
    const { running, waiting } = s.jobs
    const live = new Set([...running, ...waiting].filter(j => j.alive).map(key))
    for (const [id, hint] of hints) {
      if (!live.has(id)) hints.delete(id)
      else if (s.status.mode) delete hint.estimate_seconds
    }
    if (s.history) {
      recorded = true
      completed(times, s.history)
    } else if (!recorded && !s.status.mode) observeLegacy(s, live)
    const state = { ...s, jobs: { running: running.map(enrich), waiting: waiting.map(enrich) } }
    return state.history ? state : { ...state, observed: recent(state) }
  }

  function record(job: Job, report: Report): Result {
    const hint = hints.get(key(job)) ?? {}
    const message = validate(job, hint, report)
    if (message) return { ok: false, message }
    const { estimate_seconds: seconds, progress, dispatchId } = report
    if (dispatchId) hint.dispatchId = dispatchId
    if (seconds === null) delete hint.estimate_seconds
    else if (seconds !== undefined) hint.estimate_seconds = seconds
    if (progress) {
      const { done, total, stage } = progress
      hint.progress = { done, total, stage }
    }
    hints.set(key(job), hint)
    return { ok: true }
  }
  return { observe, record, suggest }
}

export function reports() {
  const books = new Map<string, ReturnType<typeof observations>>()
  function book(machine: string) {
    if (!books.has(machine)) books.set(machine, observations())
    return books.get(machine)!
  }
  return {
    observe(machine: string, s: Snapshot) {
      if (!s.status.instance) return book(machine).observe(s)
      books.delete(machine)
      return s
    },
    suggest: (query: Lookup) => books.get(query.machine ?? 'local')?.suggest(query) ?? null,
    record(s: Snapshot | null, report: Report): Result {
      if (s?.status.instance) return { ok: false, message: t('reportOnHost') }
      if (s?.status.mode && report?.estimate_seconds !== undefined) return { ok: false, message: t('editOnHost') }
      const job = eligible(s, report)
      if (!job) return { ok: false, message: t('noTicket') }
      return book(report.machine ?? 'local').record(job, report)
    }
  }
}

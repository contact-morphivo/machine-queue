import { current, manualTarget, modes, validHeadroom, validIntervalMinutes, sameHeadroom, type Control, type Entry, type Job, type Review, type Snapshot } from '../protocol.ts'
import { limits } from '../constants.ts'
import { validMargin, sameMargin, validUncertainty, supportsMode, type Margin } from '../protocol.ts'
import { validBlock, validBlocks, sameBlocks, type Blocks } from '../protocol.ts'

const text = (value: string) => typeof value === 'string' && value.trim().length > 0
const optional = (value?: string) => value === undefined || text(value)
const seconds = (value: number | null) => value === null ||
  (Number.isSafeInteger(value) && value > 0 && value <= limits.maxPriority)
const nonnegative = (n: number) => Number.isSafeInteger(n) && n >= 0

function validReview(r: Review) {
  return !!r && text(r.id) && text(r.question) && text(r.requester) && text(r.impact) && optional(r.dispatchId)
}

function validText(job: Entry | Job) {
  return optional(job.display_name) && optional(job.description) && validUncertainty(job.uncertainty ?? null) &&
    [job.uncertainty_seconds, job.estimate_min_seconds, job.estimate_max_seconds].every(n => n == null || nonnegative(n))
}

function validEntry(h: Entry) {
  return !!h && text(h.id) && text(h.label) && text(h.class) && validText(h) &&
    ['succeeded', 'failed', 'cancelled', 'unconfirmed'].includes(h.outcome) &&
    [h.ticket, h.ended_at, h.runtime_seconds, h.wait_seconds, h.attempt].every(nonnegative)
}

function validTiming(job: Job) {
  return (job.timing_alert === undefined || ['overdue', 'unestimated'].includes(job.timing_alert)) &&
    (job.overdue_seconds === undefined || nonnegative(job.overdue_seconds)) &&
    (job.attempt_since == null || nonnegative(job.attempt_since))
}

function validScore({ priority, priority_bonus, effective_priority }: Job) {
  if (priority_bonus === undefined) return effective_priority === undefined
  return priority != null && nonnegative(priority_bonus) && Number.isSafeInteger(effective_priority) &&
    priority + priority_bonus === effective_priority
}

export function validDetails(job: Job) {
  return validTiming(job) && text(job.class) && optional(job.project_id) && optional(job.profile) && validText(job) &&
    [job.relative_start_seconds, job.relative_end_seconds].every(n => n === undefined || nonnegative(n)) &&
    [job.type_labels, job.human_prompt].every(names => names === undefined || !!names && text(names.en) && optional(names.pl)) &&
    [job.window, job.manual, job.can_end_manual].every(flag => flag === undefined || typeof flag === 'boolean') &&
    (!job.competing_pids || Array.isArray(job.competing_pids)) && validScore(job)
}

function validModes({ mode, scheduling_modes: options }: Snapshot['status']) {
  if (options === undefined) return mode === undefined || modes.includes(mode)
  return Array.isArray(options) && options.every(text) && !!mode && modes.includes(mode) && options.includes(mode)
}

function validForecast(s: Snapshot) {
  const after = s.status.relative_after
  if (after !== undefined && (!Array.isArray(after) || !after.every(nonnegative))) return false
  const groups = s.status.long_exclusive
  if (groups && (!Array.isArray(groups) || !groups.every(g => g && text(g.dispatchId) &&
      Array.isArray(g.tickets) && g.tickets.every(nonnegative)))) return false
  return validModes(s.status)
}

function validInterval({ reminder_minutes, reminder_author, reminder_at }: Snapshot['status']) {
  return (reminder_minutes === undefined || validIntervalMinutes(reminder_minutes)) &&
    (reminder_author == null || text(reminder_author)) && (reminder_at == null || nonnegative(reminder_at))
}

function validTurns({ blocks, blocks_author, blocks_at, block }: Snapshot['status']) {
  return (blocks === undefined || validBlocks(blocks)) && (blocks_author == null || text(blocks_author)) &&
    (blocks_at == null || nonnegative(blocks_at)) && validBlock(block)
}

function validBounds(s: Snapshot['status']) {
  return (s.uncertainty_defaults === undefined || validMargin(s.uncertainty_defaults)) &&
    (s.uncertainty_author == null || text(s.uncertainty_author)) && (s.uncertainty_at == null || nonnegative(s.uncertainty_at)) &&
    [s.forecast_min_seconds, s.forecast_max_seconds].every(n => n == null || nonnegative(n))
}

export function validExtras(s: Snapshot) {
  return validForecast(s) && validInterval(s.status) && validBounds(s.status) && validTurns(s.status) &&
    (s.status.headroom === undefined || validHeadroom(s.status.headroom) &&
      [s.status.queue_cores, s.status.ram_floor_gb].every(n => n !== undefined && nonnegative(n))) &&
    (s.reviews === undefined || Array.isArray(s.reviews) && s.reviews.every(validReview)) &&
    (s.history === undefined || Array.isArray(s.history) && s.history.every(validEntry))
}

function allowance(s: Snapshot, { previous, headroom }: Extract<Control, { action: 'headroom' }>) {
  const current = s.status.headroom
  if (!current || !validHeadroom(previous) || !sameHeadroom(current, previous) || !validHeadroom(headroom)) return
  const { cpu_percent, ram_gb } = headroom
  return { headroom: { cpu_percent, ram_gb }, previous: { cpu_percent: current.cpu_percent, ram_gb: current.ram_gb } }
}

function marginChange(s: Snapshot, { previous, uncertainty_defaults: next }: Extract<Control, { action: 'uncertainty' }>) {
  const observed = s.status.uncertainty_defaults
  if (!observed || !validMargin(previous) || !sameMargin(observed, previous) || !validMargin(next)) return
  const pick = ({ percent, minimum_seconds }: Margin) => ({ percent, minimum_seconds })
  return { uncertainty_defaults: pick(next), previous: pick(observed) }
}

function turnChange(s: Snapshot, { previous, blocks: next }: Extract<Control, { action: 'blocks' }>) {
  const observed = s.status.blocks
  if (!observed || !validBlocks(previous) || !sameBlocks(observed, previous) || !validBlocks(next)) return
  const pick = ({ exclusive_minutes, shared_minutes }: Blocks) => ({ exclusive_minutes, shared_minutes })
  return { blocks: pick(next), previous: pick(observed) }
}

function timeChange(s: Snapshot, change: Extract<Control, { action: 'estimate' }>) {
  const { ticket, pid, estimate_seconds, previous, uncertainty, previous_uncertainty } = change
  const current = [...s.jobs.running, ...s.jobs.waiting].find(j => j.alive && j.ticket === ticket && j.pid === pid)
  if (!current || !seconds(estimate_seconds) || (current.estimate_seconds ?? null) !== previous) return
  const data = { ticket, estimate_seconds, previous }
  if (uncertainty === undefined && previous_uncertainty === undefined) return data
  if (!s.status.uncertainty_defaults || (current.uncertainty ?? null) !== previous_uncertainty) return
  if (validUncertainty(uncertainty) && (estimate_seconds || uncertainty === null)) return { ...data, uncertainty, previous_uncertainty }
}

function payload(s: Snapshot, change: Control) {
  if (change.action === 'uncertainty') return marginChange(s, change)
  if (change.action === 'headroom') return allowance(s, change)
  if (change.action === 'blocks') return turnChange(s, change)
  if (change.action === 'reminder') {
    const { reminder_minutes, previous } = change
    if (previous && previous === s.status.reminder_minutes && validIntervalMinutes(reminder_minutes)) {
      return { reminder_minutes, previous }
    }
    return
  }
  if (change.action === 'mode') {
    const { mode, previous } = change
    if (previous === s.status.mode && supportsMode(s.status, mode)) return { mode, previous }
  } else if (change.action === 'estimate') return timeChange(s, change)
}

// Build a small command from validated fields. No path, URL or untyped attributes cross this boundary.
export function command(s: Snapshot | null, change: Control) {
  if (!s?.status.mode || !change) return
  if (change.action === 'end-manual') {
    const { ticket, pid, since, revision } = change
    const target = manualTarget(s, ticket)
    if (!target || target.pid !== pid || target.since !== since || !current(s, change, target)) return
    return { ticket, pid, since, ...(revision && { revision }) }
  }
  const job = change.action === 'estimate' ?
    [...s.jobs.running, ...s.jobs.waiting].find(j => j.ticket === change.ticket) : undefined
  if (!current(s, change, job)) return
  const data = payload(s, change)
  return data && { ...data, ...(change.revision && { revision: change.revision }) }
}

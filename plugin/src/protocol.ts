import { defaultWaitWarning, limits, minute, percent, poll, second } from './constants.ts'
import type { Level } from './levels.ts'
import { t } from './messages.ts'

// The panel needs neither HTTP addresses nor access to Orca's CLI.
export type Progress = { done: number; total: number; stage?: string }
export const modes = ['priority', 'strict', 'shortest', 'throughput'] as const
export type Mode = typeof modes[number]

export function supportsMode(status: Snapshot['status'], mode: Mode) {
  return modes.includes(mode) && (status.scheduling_modes?.includes(mode) ?? mode !== 'strict')
}
export type Headroom = { cpu_percent: number; ram_gb: number }
/** The longest exclusive and shared turns while both kinds of work wait, in minutes. */
export type Blocks = { exclusive_minutes: number; shared_minutes: number }
export type Block = { phase: 'exclusive' | 'shared'; since: number }
export type Margin = { percent: number; minimum_seconds: number }
type Interval = {
  uncertainty?: string | null
  uncertainty_seconds?: number | null
  estimate_min_seconds?: number | null
  estimate_max_seconds?: number | null
}
// Light work and explicit exclusivity. Remote lists can hold more than ticket numbers, so views filter them.
export type AccessNotes = {
  exclusive_reason?: string
  light?: boolean
  light_converted?: boolean
  light_declined?: string
  overlapped?: unknown[]
  light_overlap?: unknown[]
}
export type Review = { id: string; ticket?: number; dispatchId?: string; question: string; requester: string; impact: string }
export type Entry = Interval & AccessNotes & {
  initial_uncertainty_seconds?: number | null
  within_initial_estimate?: boolean | null
  within_estimate?: boolean | null
  attempt_runtime_seconds?: number | null
  display_name?: string
  description?: string
  id: string; ticket: number; label: string; outcome: 'succeeded' | 'failed' | 'cancelled' | 'unconfirmed'
  ended_at: number; wait_seconds: number; runtime_seconds: number
  initial_seconds?: number | null; estimate_seconds?: number | null; attempt: number
  project_id?: string; dispatchId?: string; class: string; profile?: string; exit_code?: number | null
}
export type Stamp = { instance?: string; revision?: number }
export type Control = Stamp & (
  | { action: 'end-manual'; ticket: number; pid: number; since: number }
  | { action: 'reminder'; reminder_minutes: number; previous: number }
  | { action: 'uncertainty'; uncertainty_defaults: Margin; previous: Margin }
  | { action: 'headroom'; headroom: Headroom; previous: Headroom }
  | { action: 'blocks'; blocks: Blocks; previous: Blocks }
  | { action: 'mode'; mode: Mode; previous: Mode }
  | { action: 'estimate'; ticket: number; pid: number; estimate_seconds: number | null; previous: number | null
      uncertainty?: string | null; previous_uncertainty?: string | null })
export type Update = { machine: string; change: Control }
export type Save = (update: Update) => Promise<Result>
export type Workload = Pick<Job, 'class' | 'profile' | 'project_id'>
export type Lookup = Workload & { machine?: string }
export type Suggestion = { seconds: number; samples: number; min: number; max: number; source: 'observed' | 'completed' }
export type Report = {
  dispatchId?: string
  machine?: string
  ticket: number
  pid?: number
  estimate_seconds?: number | null
  progress?: Progress
}

export type Job = Interval & AccessNotes & {
  state?: 'waiting' | 'granted' | 'running' | 'fencing' | 'uncertain'
  version?: number
  display_name?: string
  description?: string
  initial_seconds?: number | null
  held?: boolean
  project_id?: string
  profile?: string
  type_labels?: { en: string; pl?: string }
  human_prompt?: { en: string; pl?: string }
  manual?: boolean
  can_end_manual?: boolean
  window?: boolean
  run_label?: string
  estimated_start?: number | null
  estimated_end?: number | null
  relative_start_seconds?: number
  relative_end_seconds?: number
  attempt_since?: number | null
  timing_alert?: 'overdue' | 'unestimated'
  overdue_seconds?: number
  attempt?: number
  attempt_limit?: number
  competing_pids?: number[]
  retry_reason?: string | null
  retry_state?: 'waiting' | 'running' | 'contaminated' | null
  elapsed_seconds?: number
  history_samples?: number
  dispatchId?: string
  parent?: number | null
  cpu_percent?: number
  progress?: Progress
  estimate_seconds?: number | null
  estimate_author?: string | null
  history_seconds?: number
  ticket: number
  pid: number
  alive: boolean
  label: string
  class: string
  priority: number | null
  priority_bonus?: number
  effective_priority?: number
  priority_author?: string | null
  priority_at?: number | null
  since: number
  cores: number | null
  mem_gb: number | null
  gpu_slots: number | null
  exclusive: boolean | null
  worktree: string | null
  branch: string | null
  why: string
  waits_for: number[]
}

export type Edge = { from: number; to: number; kind: string; reason: string }
export type Problem = { type: string; tickets: number[]; message?: string; pid?: number; waitMinutes?: number }
export type WaitWarning = { enabled: boolean; minutes: number }
export type Seen = Pick<Job, 'ticket' | 'display_name' | 'description' | 'label' | 'since' | 'estimate_seconds'> &
  { id: string; last_seen: number }
export type Activity = {
  sampled_at: number
  succeeded: number
  failed: number
  cancelled: number
  unconfirmed: number
  retried: number
  hourly: number[]
  samples: number
  interval_samples?: number
  interval_hits?: number
  within: number
  slower: number
  median_error_percent: number | null
  tolerance_percent: number
  median_wait_seconds: number | null
}
export type Snapshot = {
  observed?: Seen[]
  history?: Entry[]
  reviews?: Review[]
  projected?: number[][]
  status: {
    activity?: Activity
    instance?: string
    revision?: number
    headroom?: Headroom
    headroom_author?: string | null
    headroom_at?: number | null
    blocks?: Blocks
    blocks_author?: string | null
    blocks_at?: number | null
    block?: Block | null
    reminder_minutes?: number
    reminder_author?: string | null
    reminder_at?: number | null
    uncertainty_defaults?: Margin
    uncertainty_author?: string | null
    uncertainty_at?: number | null
    queue_cores?: number
    ram_floor_gb?: number
    mode?: Mode
    scheduling_modes?: string[]
    mode_author?: string | null
    mode_at?: number | null
    script_rules?: number
    forecast_seconds?: number | null
    forecast_min_seconds?: number | null
    forecast_max_seconds?: number | null
    forecast_end?: number | null
    missing_estimates?: number[]
    measurement_seconds?: number
    relative_after?: number[]
    exclusive_seconds?: number
    unknown_exclusive?: number
    long_exclusive?: { dispatchId: string; tickets: number[] }[]
    first_shared_start?: number | null
    cpu?: { logical: number; usage?: number }
    sampled_at: number
    paused: boolean
    pause_reason: string
    rules: number
    free_ram_gb: number | null
  }
  jobs: { running: Job[]; waiting: Job[] }
  // The service's graph.nodes duplicates jobs. Do not send both over the bridge.
  graph: { edges: Edge[]; cycles: number[][] }
  problems: Problem[]
}

export type Focus = { machine: string; workspace: string; reviewId?: string }
export type WorkspaceSearch = { name: string; host: string }
export type FocusResult = Result & { search?: WorkspaceSearch }
export type Space = {
  id: string; name: string; path: string; hostId: string | null
  badge?: string; windowKey?: string
}
export type Worker = {
  terminal?: string
  workspace?: string
  workspaceName?: string
  agent: string
  dispatchId: string
  taskId: string
  path: string
  branch: string
}

export type Machine = {
  waitWarning?: WaitWarning
  reminderConflict?: boolean
  spaces?: Space[]
  peerName?: string
  language?: string
  priorityLevels?: string
  id: string
  name: string
  detail: string
  snapshot: Snapshot | null
  error?: string
  failures?: number
  workers: Worker[]
  worktrees: Record<number, string>
  workersError?: string
}

export function connected(machine?: Machine) {
  return !!machine?.snapshot && !machine.error
}

// A provider may use a different warning threshold. Use the same host clock
// for both timestamps and keep the raw problem list available to other clients.
export function visibleProblems({ snapshot, waitWarning = defaultWaitWarning }: Machine) {
  if (!snapshot) return []
  const problems = snapshot.problems.filter(p => p.type !== 'long_wait')
  if (!waitWarning.enabled) return problems
  const cutoff = snapshot.status.sampled_at - waitWarning.minutes * minute / second
  for (const job of snapshot.jobs.waiting) {
    if (!job.alive || (job.state && job.state !== 'waiting')) continue
    if (job.since > 0 && job.since < cutoff) {
      problems.push({ type: 'long_wait', tickets: [job.ticket], waitMinutes: waitWarning.minutes })
    }
  }
  return problems
}

export function splitProblems(problems: Problem[] = []) {
  const errors: Problem[] = []
  const warnings: Problem[] = []
  for (const p of problems) {
    if (p.type === 'long_wait' || p.type === 'orphan') warnings.push(p)
    else errors.push(p)
  }
  const threshold = warnings.find(p => p.type === 'long_wait')?.waitMinutes
  const warningLabel = [t('warnings', warnings.length), threshold && t('waitLimit', threshold)]
    .filter(Boolean).join(' · ')
  const summary = [errors.length && t('errors', errors.length), warnings.length && warningLabel]
    .filter(Boolean).join(' · ')
  return { errors, warnings, summary, warningLabel }
}

// Read-only after the first failed attempt. Reserve the visible alert for a sustained outage.
export function disconnected(machine: Machine) {
  return !connected(machine) && (machine.failures ?? poll.alertAfter) >= poll.alertAfter
}

/** The id of this computer's own queue. */
export const localMachine = 'local'

/** Local wall-clock HH:MM of a sample time in seconds. */
export function clockTime(seconds: number) {
  const at = new Date(seconds * second)
  return [at.getHours(), at.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
}

// Only the view may reuse the last observation. Never hand a cached route to a write.
export function retain(previous: Machine[], next: Machine[]) {
  return next.map(machine => {
    if (connected(machine)) return machine
    const saved = previous.find(row => row.id === machine.id)
    const failures = machine.failures ?? Math.min(poll.alertAfter, (saved?.failures ?? 0) + 1)
    const error = machine.error || t('unavailable')
    if (machine.snapshot || !saved?.snapshot) return { ...machine, failures, error }
    return { ...saved, failures, error: t('lastState', error, clockTime(saved.snapshot.status.sampled_at)) }
  })
}

export type Change = Stamp & {
  ticket: number
  pid: number
  since: number
  previous: number
  priority: number
}

export type Priority = Change & { machine: string }
export type Result = { ok: true } | { ok: false; message: string }

export interface QueueSource {
  read(refresh: boolean): Promise<Machine[]>
  priority(request: Priority, signal: AbortSignal): Promise<Result>
  control?(request: Update, signal: AbortSignal): Promise<Result>
  close(): void
}

export function validPriority(n: number) {
  return Number.isInteger(n) && Math.abs(n) <= limits.maxPriority
}

export function validIntervalMinutes(minutes: number) {
  return Number.isInteger(minutes) && minutes > 0 && minutes <= limits.maxIntervalMinutes
}

export function validMargin(m?: Margin): m is Margin {
  return !!m && Number.isInteger(m.percent) && m.percent >= 0 && m.percent <= percent &&
    Number.isInteger(m.minimum_seconds) && m.minimum_seconds >= 0 && m.minimum_seconds <= limits.maxPriority
}

export function sameMargin(a: Margin, b: Margin) {
  return a.percent === b.percent && a.minimum_seconds === b.minimum_seconds
}

export function validUncertainty(value: unknown): value is string | null {
  return value === null || typeof value === 'string' && /^(?:(?:0|[1-9][0-9]?|100)%|(?:0|[1-9][0-9]{0,8})s)$/.test(value)
}

export function validHeadroom(h?: Headroom): h is Headroom {
  return !!h && Number.isInteger(h.cpu_percent) && h.cpu_percent >= 0 && h.cpu_percent <= percent &&
    Number.isInteger(h.ram_gb) && h.ram_gb >= 0 && h.ram_gb <= limits.maxRamGb
}

export function sameHeadroom(a: Headroom, b: Headroom) {
  return a.cpu_percent === b.cpu_percent && a.ram_gb === b.ram_gb
}

export function validBlocks(b?: Blocks): b is Blocks {
  return !!b && validIntervalMinutes(b.exclusive_minutes) && validIntervalMinutes(b.shared_minutes)
}

export function sameBlocks(a: Blocks, b: Blocks) {
  return a.exclusive_minutes === b.exclusive_minutes && a.shared_minutes === b.shared_minutes
}

export function validBlock(b?: Block | null) {
  return b == null || ['exclusive', 'shared'].includes(b.phase) && Number.isSafeInteger(b.since) && b.since > 0
}

export function stamp(snapshot: Snapshot | null, job?: Job): Stamp {
  const status = snapshot?.status
  if (!status?.instance) return {}
  return { instance: status.instance, revision: job ? job.version : status.revision }
}

export function current(snapshot: Snapshot, change: Stamp, job?: Job) {
  const expected = stamp(snapshot, job)
  return expected.instance === change.instance && expected.revision === change.revision &&
    (!expected.instance || Number.isSafeInteger(expected.revision))
}

export function manualTarget(snapshot: Snapshot, ticket: number) {
  const job = snapshot.jobs.running.find(row => row.ticket === ticket)
  if (!job?.alive || job.can_end_manual !== true || job.manual !== true) return
  if (job.state && job.state !== 'running' || job.retry_state === 'waiting') return
  if ([ticket, job.pid, job.since].every(n => Number.isSafeInteger(n) && n > 0)) return job
}

export function sameWaitingJob(snapshot: Snapshot | null, change: Change) {
  return snapshot?.jobs.waiting.some(job => job.ticket === change.ticket && job.alive &&
    job.priority === change.previous && job.since === change.since && job.pid === change.pid &&
    current(snapshot, change, job)) ?? false
}

declare module 'orca' {
  interface PluginRequests {
    'queue.read': { input: { refresh?: boolean; locale?: string }; output: Machine[] }
    'queue.priorities': { output: Level[] }
    'queue.priority': { input: Priority; output: Result }
    'queue.progress': { input: Report; output: Result }
    'queue.suggest': { input: Lookup; output: Suggestion | null }
    'queue.control': { input: Update; output: Result }
    'queue.localControl': { input: Control; output: Result }
    'queue.focus': { input: Focus; output: Result }
    // A paired, separately approved development copy only serves its own queue.
    'queue.local': { output: Snapshot }
    'queue.localPriority': { input: Change; output: Result }
  }
}

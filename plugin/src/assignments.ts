import type { Job, Machine, Review, Snapshot } from './protocol.ts'
import { lang, t } from './messages.ts'

// This is user-reported metadata. Never use a label to authorize a write or open an arbitrary path.
const suffix = / \[omq:(ctx_[0-9a-f]{12})(?::([1-9]\d{0,8}))?\](?=(?: \[game\])?(?: \[window\])?$)/

export function annotate(job: Job): Job {
  const match = suffix.exec(job.label)
  if (!match || !job.label.slice(0, match.index).trim()) return job
  const [, dispatchId, duration] = match
  const label = job.label.replace(suffix, '')
  return { ...job, label, dispatchId: job.dispatchId ?? dispatchId,
    ...(duration && job.estimate_seconds === undefined && { estimate_seconds: Number(duration) }) }
}

export function assignments(machine: Machine, job: Job) {
  const path = machine.worktrees[job.ticket]
  return machine.workers.filter(worker => job.dispatchId
    ? worker.dispatchId === job.dispatchId && (!path || path === worker.path)
    : worker.path === path)
}

function impact(state: Snapshot, job: Job, planned: boolean) {
  const dedicated = job.exclusive
  if (planned) return t(dedicated ? 'willHoldAll' : 'willHoldExclusive')
  const affected = state.jobs.waiting.filter(j => j.alive && j.waits_for.includes(job.ticket))
  const text = t(dedicated ? 'holdsAll' : 'holdsExclusive')
  return affected.length ? text + ' · ' + t('heldTickets', affected.map(j => '#' + j.ticket).join(', ')) : text
}

// A worker can ask several unrelated questions. Only a ticket on this machine ties a review to a job.
export function humanStep(state: Snapshot, job: Job, running: boolean) {
  if (!job.alive || job.state === 'fencing' || job.state === 'uncertain') return
  const review = state.reviews?.find(item => item.ticket === job.ticket)
  if (review) return { planned: false, explicit: true, question: review.question, impact: review.impact }
  if (job.manual !== true) return
  const planned = !running || job.state === 'granted' || job.retry_state === 'waiting'
  const question = job.human_prompt?.[lang()] || job.human_prompt?.en || t(planned ? 'manualLater' : 'manualTest')
  return { planned, explicit: false, question, impact: impact(state, job, planned) }
}

export function requests(machine: Machine): Review[] {
  const state = machine.snapshot
  if (!state) return []
  const ready: Review[] = []
  for (const job of state.jobs.running) {
    const step = humanStep(state, job, true)
    if (!step || step.planned || step.explicit) continue
    const owners = assignments(machine, job)
    ready.push({
      id: 'ticket/' + job.ticket + '/' + job.pid,
      ticket: job.ticket,
      requester: '#' + job.ticket + ' · ' + (job.display_name || job.label),
      question: step.question, impact: step.impact,
      dispatchId: owners.length === 1 ? owners[0].dispatchId : undefined
    })
  }
  return [...ready, ...(state.reviews ?? [])]
}

// Use only the host inventory. A reminder's display name and dispatch ID are supplied by its author,
// so a request tied to a ticket links only when that ticket's worktree is the claimed worker's own.
export function reviewTarget(machine: Machine, dispatchId?: string, ticket?: number) {
  if (!dispatchId) return
  const owners = machine.workers.filter(w => w.dispatchId === dispatchId)
  if (owners.length !== 1) return
  const path = ticket === undefined ? undefined : machine.worktrees[ticket]
  if (path && path !== owners[0].path) return
  const matches = machine.spaces?.filter(space => space.path === owners[0].path)
  return matches?.length === 1 ? matches[0] : undefined
}

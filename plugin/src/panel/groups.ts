import type { Edge, Job, Snapshot } from '../protocol.ts'
import { t } from '../messages.ts'

export function groupNumber(state: Snapshot, ticket: number) {
  const index = state.projected?.findIndex(group => group.includes(ticket))
  return index !== undefined && index >= 0 ? index + 1 : undefined
}

// Backfill can start one job while others from the same or earlier group still run.
function releases(state: Snapshot) {
  const jobs = [...state.jobs.running, ...state.jobs.waiting]
  if (!state.status.mode && !jobs.some(j => j.estimated_start != null)) return
  const ends = new Map<number, number[]>()
  for (const job of jobs) {
    const end = job.estimated_end
    if (job.alive && end != null) ends.set(end, [...ends.get(end) ?? [], job.ticket])
  }
  return ends
}

// Create a display model for the projection. Cards and the current graph always use the source data.
export function grouped(state: Snapshot): Snapshot {
  if (!state.projected || state.graph.cycles.length || state.status.paused) return state
  const { running } = state.jobs
  const remaining = new Map(state.jobs.waiting.map(j => [j.ticket, j]))
  const waiting: Job[] = []
  const edges: Edge[] = []
  const ends = releases(state)
  let previous = running.filter(j => j.alive).map(j => j.ticket)
  for (const group of state.projected) {
    for (const ticket of group) {
      const job = remaining.get(ticket)
      if (!job) return state
      remaining.delete(ticket)
      const links = ends ? ends.get(job.estimated_start!) ?? [] : previous
      waiting.push({ ...job, waits_for: links, why: '' })
      for (const to of links) edges.push({ from: ticket, to, kind: 'forecast', reason: t('predictedEdge') })
    }
    previous = group
  }
  waiting.push(...remaining.values())
  return { ...state, graph: { edges, cycles: [] }, jobs: { running, waiting } }
}

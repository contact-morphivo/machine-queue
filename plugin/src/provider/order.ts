import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { limits, timeout } from '../constants.ts'
import type { Job, Snapshot } from '../protocol.ts'
import { python } from './service.ts'

// Only a local, explicitly configured project supplies the executable module. The HTTP
// response contributes numeric observations and the job class, never paths or commands.
function request({ ticket, priority, since, cores, mem_gb, gpu_slots, exclusive, class: kind, manual }: Job) {
  return { ticket, priority, since, cores, mem_gb, gpu_slots, exclusive, class: kind, manual }
}

type Input = { sample: number; cores: number; waiting: ReturnType<typeof request>[] }
type Query = (path: string, input: Input, signal: AbortSignal) => Promise<unknown>

const query: Query = (path, data, signal) => new Promise((resolve, reject) => {
  const script = fileURLToPath(new URL('./waves.py', import.meta.url))
  const child = execFile(python, ['-IB', script, path], {
    signal, timeout: timeout.forecast, windowsHide: true
  }, (error, output) => {
    if (error) return reject(error)
    try { resolve(JSON.parse(output)) } catch (issue) { reject(issue) }
  })
  child.stdin?.on('error', reject).end(JSON.stringify(data))
})

export function complete(groups: unknown, jobs: Job[]): groups is number[][] {
  if (!Array.isArray(groups) || !groups.every(g => Array.isArray(g) && g.length)) return false
  const remaining = new Set(jobs.filter(j => j.alive).map(j => j.ticket))
  return groups.flat().every(ticket => remaining.delete(ticket)) && remaining.size === 0
}

function hostForecast({ status, projected, jobs }: Snapshot) {
  return status.mode || projected || [...jobs.running, ...jobs.waiting].some(j => j.project_id)
}

export async function order(path: string | undefined, state: Snapshot, signal: AbortSignal, run: Query = query) {
  const { status, graph, jobs } = state
  if (hostForecast(state)) return state
  const cores = status.cpu?.logical
  const live = jobs.waiting.filter(job => job.alive)
  if (!path || !cores || status.paused || graph.cycles.length || live.length < 2 || live.length > limits.forecast) return state
  if (live.some(j => j.parent || (j.why && !j.waits_for.length)) || jobs.running.some(j => j.waits_for.length)) return state
  const data = { sample: status.sampled_at, cores, waiting: live.map(request) }
  try {
    const groups = await run(path, data, signal)
    if (complete(groups, live)) return { ...state, projected: groups }
  } catch { /* An optional forecast must never hide the actual queue. */ }
  return state
}

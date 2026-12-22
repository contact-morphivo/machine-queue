import type { Edge, Job, Problem, Snapshot } from '../protocol.ts'
import { defaultWaitWarning, minute, second } from '../constants.ts'
import { exclusiveMessage, lang, reason, t, type Message } from '../messages.ts'

const units = minute / second
const pad = (n: number) => String(n).padStart(2, '0')
const names = new Set(['build', 'ctest', 'timing', 'window', 'verify', 'other'])

export const clockTime = (time: number) => new Date(time * second)
  .toLocaleTimeString(lang(), { hour: '2-digit', minute: '2-digit', hour12: false })

export function editStamp(actor?: string | null, at?: number | null) {
  if (!actor || typeof actor !== 'string') return ''
  const date = Number.isFinite(at) ? new Date(at! * second).toLocaleString(lang()) : ''
  return [t('changedBy', actor), date].filter(Boolean).join(' · ')
}

export function age(sample: number, since: number, format: 'clock' | 'minutes' = 'clock') {
  const seconds = Math.max(0, Math.floor(sample - since))
  const minutes = Math.floor(seconds / units)
  const hours = format === 'minutes' ? 0 : Math.floor(minutes / units)
  return (hours ? hours + ':' + pad(minutes % units) : minutes) + ':' + pad(seconds % units)
}

export const title = (j: Job) => `#${j.ticket} · ${brief(j).name}`
export function brief(job: Job) {
  const name = job.display_name || job.label
  const text = job.description?.trim()
  const parts = !text && job.display_name ? /^(.+?) (?:—|·) (.+)$/.exec(name) : null
  if (parts) return { name: parts[1], description: parts[2] }
  return { name, description: text && text !== name ? text : '' }
}

function typeName(job: Job) {
  const { class: kind, project_id, type_labels } = job
  if (type_labels) return type_labels[lang()] ?? type_labels.en
  return !project_id && names.has(kind) ? t(kind as Message) : kind
}

export function category(job: Job) {
  return job.light === true ? typeName(job) + ' · ' + t('light') : typeName(job)
}

export function attempt(job: Job) {
  if (!job.attempt || !job.attempt_limit || job.attempt_limit <= 1) return ''
  const build = job.retry_reason === 'outside_build'
  const wait = build ? t('waits') + ' ' + t('buildEnd') : t('retryWaiting')
  const status = job.retry_state === 'waiting' ? wait :
    job.retry_state === 'contaminated' ? t('retryInvalid') : ''
  const pids = job.competing_pids?.join(', ')
  const cause = pids && (build && job.retry_state === 'waiting' ? 'PID ' + pids : t(build ? 'buildBusy' : 'gpuBusy', pids))
  return [t('attempt', job.attempt, job.attempt_limit), status, cause].filter(Boolean).join(' · ')
}

export function reservation(j: Job) {
  return {
    cpu: 'CPU × ' + (j.cores ?? '—'),
    ram: 'RAM ' + (j.mem_gb == null ? '—' : j.mem_gb + ' GB'),
    gpu: 'GPU × ' + (j.gpu_slots ?? '—')
  }
}

const pauseReasons: [string, Message][] = [
  ['unregistered build active', 'buildEnd'],
  ['paused', 'resume'], ['his game', 'game'], ['other games', 'gpu'],
  ['memory:', 'ram'], ['busy:', 'lock'], ['needs ', 'cores'], ['all CPU reserved for the user', 'reserveCPU']
]

export function edgeReason(edge: Edge, state: Snapshot) {
  const { from, to } = edge
  if (edge.reason !== exclusiveMessage && edge.reason !== 'Exclusive access') return reason(edge.reason)
  const { running, waiting } = state.jobs
  const holder = running.find(j => j.ticket === to && j.alive)
  const requester = waiting.find(j => j.ticket === from)
  if (holder?.exclusive) return [t('holds', to), requester?.exclusive && t('alsoNeeds', from)].filter(Boolean).join(' ')
  if (waiting.some(j => j.ticket === to && j.exclusive)) {
    return requester?.exclusive ? t('bothExclusive', to, from) : t('needsExclusive', to)
  }
  return requester?.exclusive ? t('waitsExclusive', from, to) : reason(edge.reason)
}

export function help(j: Job, state: Snapshot) {
  const reasons = new Set(state.graph.edges.filter(e => e.from === j.ticket).map(e => edgeReason(e, state)))
  return [...reasons].join(' · ')
}

export function explanation(j: Job, waiting: boolean) {
  if (j.state === 'fencing' || j.state === 'granted') return t(j.state)
  if (j.state === 'uncertain') return t('verifyingExit')
  if (!j.alive) return t('ended')
  if (j.waits_for.length) return t(waiting ? 'waits' : 'child') + ' ' + j.waits_for.map(n => '#' + n).join(', ')
  if (!waiting) return ''
  if (!j.why) return t('start')
  const budget = /^needs (\d+) cores of (\d+)$/.exec(j.why)
  if (budget) return t('overBudget', budget[1], budget[2])
  const translated = pauseReasons.find(([prefix]) => j.why.startsWith(prefix))
  if (translated) return t('waits') + ' ' + t(translated[1])
  return j.state ? reason(j.why) : t('waitsShort') + ' · ' + reason(j.why)
}

export function problem(p: Problem) {
  const path = p.tickets.map(n => '#' + n).join(' → ')
  switch (p.type) {
    case 'cycle': return t('cycle') + ' · ' + path
    case 'long_wait': return t('long', path, p.waitMinutes ?? defaultWaitWarning.minutes)
    case 'dead_pid': return path + ' · ' + t('died', p.pid ?? '—')
    case 'dead_wait': return path + ' · ' + t('deadWait')
    case 'orphan': return path + ' · ' + t('orphan')
    case 'unconfirmed': return path + ' · ' + t('verifyingExit')
    default: return p.message || p.type + ' · ' + path
  }
}

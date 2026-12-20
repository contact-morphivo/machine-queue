import { createHash } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { requests } from './assignments.ts'
import { noticeBurst, notificationLimit, stageLimit } from './constants.ts'
import { connected, type Job, type Machine, type Review } from './protocol.ts'
import { t } from './messages.ts'

const key = 'human-notices-v1'
type Notice = { title: string; body: string }

function line(value: string) {
  return value.replace(/\s+/gu, ' ').trim().slice(0, stageLimit)
}

function content(machine: string, review: Review, job?: Job): Notice {
  const title = line(machine) + ' · ' + line(job?.display_name || job?.label || review.requester)
  const topic = t('needsYou') + (review.ticket ? ' · #' + review.ticket : '')
  const detail = job ? job.run_label : review.question
  const caption = typeof detail === 'string' && line(detail)
  return { title, body: caption ? topic + '\n' + caption : topic }
}

function collect(machines: Machine[]) {
  const notices = new Map<string, Notice>()
  for (const host of machines.filter(connected)) {
    const state = host.snapshot!
    const jobs = [...state.jobs.running, ...state.jobs.waiting]
    for (const review of requests(host)) {
      const job = jobs.find(row => row.ticket === review.ticket)
      if (notices.size >= notificationLimit) return notices
      const identity = JSON.stringify([host.id, review.ticket ?? review.id])
      const id = createHash('sha256').update(identity).digest('hex')
      notices.set(id, content(host.name, review, job))
    }
  }
  return notices
}

async function show(orca: OrcaWorkerApi, notice: Notice) {
  try {
    const result = await orca.host.call('notifications.show', notice)
    if (result.delivered) return
  } catch { /* A lost receipt may mean the notification was shown. */ }
  orca.log('Desktop notification unconfirmed. Check Orca notification permissions.')
}

async function stored(orca: OrcaWorkerApi) {
  const { value } = await orca.host.call('storage.get', { key })
  return new Set(Array.isArray(value) ? value.filter((item: unknown) => typeof item === 'string') : [])
}

export function notifications(orca: OrcaWorkerApi, active = () => true) {
  const allowed = ['notifications:show', 'storage:own'].every(kind => orca.grantedCapabilities.includes(kind))
  let seen: Set<string> | undefined
  let latest = new Map<string, Notice>()
  let pending = Promise.resolve()

  async function deliver() {
    if (!active() || !latest.size) return
    seen ??= await stored(orca)
    if (![...latest.keys()].some(id => !seen!.has(id))) return
    const settings = await orca.settings.get()
    // A settings read can overlap another poll. Reserve the exact batch we intend to deliver.
    const batch = latest
    const fresh = [...batch.keys()].filter(id => !seen!.has(id))
    if (!fresh.length || !active()) return
    // Reserve delivery before invoking the desktop. Keep active IDs even in a large batch.
    const old = [...seen].filter(id => !batch.has(id)).slice(-notificationLimit)
    const value = [...old, ...batch.keys()]
    await orca.host.call('storage.set', { key, value })
    seen = new Set(value)
    if (settings.humanNotifications === false) return
    // A burst of requests (or a hostile peer) gets a few notifications and one summary, never a flood.
    for (const id of fresh.slice(0, noticeBurst)) {
      const notice = batch.get(id)
      if (notice && active()) await show(orca, notice)
    }
    const rest = fresh.length - noticeBurst
    if (rest > 0 && active()) await show(orca, { title: t('needsYou'), body: t('moreNeedYou', rest) })
  }

  return (machines: Machine[]) => {
    if (!allowed) return pending
    latest = collect(machines)
    pending = pending.then(deliver).catch(() => orca.log('Desktop notification state unavailable. Retrying on refresh.'))
    return pending
  }
}

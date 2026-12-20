import type { Job, Machine, Report, Result, Save } from '../protocol.ts'
import { connected, stamp } from '../protocol.ts'
import { limits, minute, second } from '../constants.ts'
import { t } from '../messages.ts'
import { find, write } from './dom.ts'
import { title } from './labels.ts'
import { runtime } from './forecast.ts'
import { marginEditor } from './margin.ts'

const units = minute / second

function runtimeSeconds(minutes: string, seconds: string) {
  const mins = minutes.trim().replace(',', '.') || '0'
  const rest = seconds.trim() || '0'
  if (!/^\d+(\.\d+)?$/.test(mins) || !/^\d+$/.test(rest) || Number(rest) >= units) return
  // Keep decimal minutes from pasted estimates, without adding leftover seconds twice.
  if (mins.includes('.') && Number(rest)) return
  const total = Math.round(Number(mins) * units) + Number(rest)
  if (total > 0 && total <= limits.maxPriority) return total
}

export function estimateEditor(doc: Document, save: (report: Report) => Promise<Result>, done: (note: string) => void, persist?: Save) {
  const form = find<HTMLFormElement>(doc, '#estimate')
  const input = find<HTMLInputElement>(form, '#minutes')
  const remainder = find<HTMLInputElement>(form, '#seconds')
  const apply = find<HTMLButtonElement>(form, '#applyTime')
  const cancel = find<HTMLButtonElement>(form, '#cancelTime')
  const clear = find<HTMLButtonElement>(form, '#clearTime')
  const error = find(form, '#timeError')
  const margin = marginEditor(doc)
  let draft: Report
  let submit: (seconds: number | null, fields: object) => Promise<Result>
  let busy = false

  function close() {
    form.hidden = true
    doc.body.append(form)
  }

  function open(m: Machine, job: Job, card?: HTMLElement) {
    if (!connected(m) || !job.alive || busy) return
    draft = { machine: m.id, ticket: job.ticket, pid: job.pid }
    const { ticket, pid, estimate_seconds } = job
    const previous = estimate_seconds ?? null
    const shared = m.snapshot?.status.mode && persist
    const pinned = stamp(m.snapshot, job)
    margin.load(job, shared ? m.snapshot!.status.uncertainty_defaults : undefined)
    submit = shared ? (seconds, fields) => shared({ machine: m.id, change: { action: 'estimate', ticket, pid, ...pinned, ...fields,
      estimate_seconds: seconds, previous } }) : seconds => save({ ...draft, estimate_seconds: seconds })
    const hint = runtime(job, 0)
    write(find(form, '#editHelp'), t(shared ? 'sharedEstimate' : 'estimateHelp'))
    write(find(form, '#which'), m.name + ' · ' + title(job))
    write(find(form, '#hintSource'), hint?.basis ?? '')
    write(error, '')
    input.value = hint ? String(Math.floor(hint.seconds / units)) : ''
    remainder.value = hint ? String(hint.seconds % units) : ''
    clear.hidden = !job.estimate_seconds
    apply.disabled = clear.disabled = false
    const anchor = card ?? find(doc, '#timeline')
    anchor.append(form)
    form.hidden = false
    input.focus({ preventScroll: true })
    input.select()
    form.scrollIntoView({ block: 'nearest' })
  }

  function update(m?: Machine) {
    if (form.hidden) return
    if (m && draft.machine !== m.id) return close()
    if (busy) return
    const jobs = m?.snapshot?.jobs
    const matches = jobs && [...jobs.running, ...jobs.waiting].some(j =>
      j.ticket === draft.ticket && j.pid === draft.pid && j.alive)
    if (!matches || !connected(m)) {
      apply.disabled = clear.disabled = true
      write(error, t('noTicket'))
    }
  }

  async function send(seconds: number | null) {
    if (busy || apply.disabled) return
    const fields = margin.read(seconds)
    if (!fields) return write(error, t('invalidMargin'))
    busy = cancel.disabled = apply.disabled = clear.disabled = true
    try {
      const result = await submit(seconds, fields)
      if (!result.ok) return write(error, result.message)
      close()
      done(t('saveTime', draft.ticket))
    } catch {
      write(error, t('failedTime'))
    } finally {
      busy = cancel.disabled = apply.disabled = clear.disabled = false
    }
  }

  clear.onclick = () => void send(null)
  cancel.onclick = close
  form.onkeydown = event => { if (!busy && event.key === 'Escape') close() }
  form.onsubmit = event => {
    event.preventDefault()
    const seconds = runtimeSeconds(input.value, remainder.value)
    if (!seconds) return write(error, t('badTime'))
    void send(seconds)
  }
  return { open, update }
}

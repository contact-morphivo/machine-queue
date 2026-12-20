import { connected, manualTarget, stamp, type Control, type Machine, type Result, type Save } from '../protocol.ts'
import { lang, t } from '../messages.ts'
import { find, write } from './dom.ts'

type Request = { machine: string; change: Extract<Control, { action: 'end-manual' }> }
function bind(box: HTMLElement, name: string, request: Request, save: Save, refresh: () => void) {
  const open = find<HTMLButtonElement>(box, '.endManual')
  const check = find(box, '.endCheck')
  const confirm = find<HTMLButtonElement>(box, '.confirmEnd')
  const keep = find<HTMLButtonElement>(box, '.keepManual')
  const status = find(box, '.endStatus')
  check.hidden = true
  open.disabled = keep.disabled = confirm.disabled = false
  const question = t('endQuestion', request.change.ticket, name)
  check.setAttribute('aria-label', question)
  write(open, t('endManual'))
  write(find(box, '.endQuestion'), question)
  write(find(box, '.endWarning'), t('endWarning'))
  write(confirm, t('confirmEnd'))
  write(keep, t('keepManual'))
  write(status, '')
  open.onclick = () => {
    check.hidden = false
    write(status, '')
    keep.focus({ preventScroll: true })
    check.scrollIntoView({ block: 'nearest' })
  }
  keep.onclick = () => {
    check.hidden = true
    open.focus({ preventScroll: true })
  }
  check.onkeydown = event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    keep.click()
  }
  const send = async () => {
    if (check.hidden || confirm.disabled || box.hidden) return
    confirm.disabled = keep.disabled = open.disabled = true
    write(confirm, t('endingManual'))
    let result: Result
    try { result = await save(request) }
    catch { result = { ok: false, message: t('uncertain') } }
    // A poll may have reused this DOM node for another process or machine.
    if (confirm.onclick === send) {
      check.hidden = true
      open.disabled = keep.disabled = confirm.disabled = result.ok
      write(confirm, t('confirmEnd'))
      status.classList.toggle('cycle', !result.ok)
      write(status, result.ok ? t('endRequested') : result.message)
    }
    refresh()
  }
  confirm.onclick = send
}

export function manualActions(doc: Document, save: Save, refresh: () => void) {
  return (machine: Machine) => {
    const state = machine.snapshot
    for (const card of doc.querySelectorAll<HTMLElement>('#running article')) {
      const box = find(card, '.manualTools')
      const ticket = Number(card.dataset.key)
      const job = connected(machine) && state?.status.mode && manualTarget(state, ticket)
      box.hidden = !job
      if (!job) {
        delete box.dataset.bound
        find(box, '.endCheck').hidden = true
        continue
      }
      const change = { action: 'end-manual', ticket, pid: job.pid, since: job.since, ...stamp(state, job) } as const
      const request = { machine: machine.id, change }
      const key = JSON.stringify([lang(), machine.name, request])
      if (box.dataset.bound === key) continue
      box.dataset.bound = key
      bind(box, machine.name, request, save, refresh)
    }
  }
}

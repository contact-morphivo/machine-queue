import { connected, sameWaitingJob, stamp, type Job, type Machine, type Priority, type Result } from '../protocol.ts'
import { label, levels, type Level } from '../levels.ts'
import { t } from '../messages.ts'
import { find, write } from './dom.ts'
import { title } from './labels.ts'

function populate(input: HTMLSelectElement, choices: Level[], previous: number) {
  input.replaceChildren()
  function option(value: number, name: string, disabled: boolean) {
    const node = input.ownerDocument.createElement('option')
    node.value = String(value)
    node.textContent = name
    node.disabled = disabled
    input.append(node)
  }
  if (!choices.some(row => row.value === previous)) option(previous, label(choices, previous), true)
  for (const { value, name } of choices) option(value, name + ' (' + value + ')', false)
  input.value = String(previous)
}

export function priorityEditor(doc: Document, save: (request: Priority) => Promise<Result>,
                               done: (message: string) => void) {
  const form = find<HTMLFormElement>(doc, '#priority')
  const input = find<HTMLSelectElement>(form, '#value')
  const cancel = find<HTMLButtonElement>(form, '#cancel')
  const confirm = find<HTMLButtonElement>(form, '#confirm')
  const error = find(form, '#validation')
  const summary = find(form, '#summary')
  let draft: Priority
  let choices: Level[]
  let configured: string | undefined
  let busy = false
  let active = false
  let trigger: HTMLElement | null = null

  function close() {
    active = false
    form.hidden = true
    form.prepend(input)
    if (trigger) {
      trigger.hidden = false
      trigger.focus({ preventScroll: true })
    }
    doc.body.append(form)
  }

  function open(machine: Machine, job: Job) {
    if (busy || job.priority == null || !connected(machine)) return
    if (active) close()
    active = true
    const { ticket, pid, since, priority } = job
    draft = { machine: machine.id, ticket, pid, since, previous: priority, priority, ...stamp(machine.snapshot, job) }
    configured = machine.priorityLevels
    choices = levels(configured)
    form.setAttribute('aria-label', machine.name + ' · ' + title(job))
    write(confirm, t('apply'))
    write(error, '')
    write(summary, '')
    confirm.disabled = input.disabled = false
    populate(input, choices, priority)
    const group = find(doc, '#waiting')
    const row = group.querySelector(`article[data-key="${ticket}"]`) ?? group
    trigger = row.querySelector<HTMLElement>('.priority')
    if (trigger) {
      trigger.after(input)
      trigger.hidden = true
      trigger.parentElement!.after(form)
    } else {
      row.append(input, form)
    }
    form.hidden = true
    input.focus({ preventScroll: true })
    // Some Orca versions isolate the frame, where browsers disallow showPicker.
    try { input.showPicker?.() } catch { /* The same native select is reachable inline. */ }
  }

  function update(machine?: Machine) {
    if (!active || busy) return
    if (!connected(machine) || machine?.id !== draft.machine || machine.priorityLevels !== configured ||
        !sameWaitingJob(machine.snapshot, draft)) {
      form.hidden = false
      confirm.disabled = input.disabled = true
      write(error, t('stale'))
      const removed = machine?.snapshot && !machine.snapshot.jobs.waiting.some(j => j.ticket === draft.ticket)
      if (removed || (machine && machine.id !== draft.machine)) close()
    }
  }

  function review() {
    form.hidden = false
    const priority = Number(input.value)
    if (!input.value || priority === draft.previous || !choices.some(l => l.value === priority)) {
      write(error, t('selectDifferent'))
      return false
    }
    draft.priority = priority
    write(error, '')
    write(summary, t('priority') + ' ' + label(choices, draft.previous) + ' → ' + label(choices, priority))
    return true
  }

  input.onchange = review
  input.onblur = () => { if (active && form.hidden && !busy) close() }
  cancel.onclick = close
  input.onkeydown = form.onkeydown = event => { if (!busy && event.key === 'Escape') close() }
  form.onsubmit = async event => {
    event.preventDefault()
    if (busy || confirm.disabled || form.hidden || !review()) return
    busy = cancel.disabled = confirm.disabled = input.disabled = true
    write(confirm, t('saving'))
    let result: Result | undefined
    try {
      result = await save(draft)
    } catch { /* The write may already have reached the service. */ }
    busy = cancel.disabled = false
    close()
    done(result?.ok ? t('saved', draft.ticket, label(choices, draft.priority)) : result?.message || t('uncertain'))
  }
  return { open, update }
}

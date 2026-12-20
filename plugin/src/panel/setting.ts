import { connected, current, stamp, type Control, type Machine, type Save, type Stamp } from '../protocol.ts'
import { t } from '../messages.ts'
import { find, write } from './dom.ts'

export const whole = (input: HTMLInputElement) => /^\d+$/.test(input.value.trim()) ? Number(input.value) : NaN

type Setting<T> = {
  value(host: Machine): T | undefined
  read(): T
  fill(value: T): void
  error(value: T): string
  same(a: T, b: T): boolean
  change(previous: T, value: T): Control
}

// Hold one machine's observed value and revision while the user is editing.
// A late reply cannot close a different draft, even after switching back.
export function settingForm<T>(box: HTMLDetailsElement, save: Save, done: (note: string) => void, setting: Setting<T>) {
  const form = find<HTMLFormElement>(box, 'form')
  const submit = find<HTMLButtonElement>(form, 'button[type=submit]')
  const cancel = find<HTMLButtonElement>(form, 'button[type=button]')
  const inputs = form.querySelectorAll('input')
  const alert = find(form, '[role=alert]')
  let host: Machine
  let draft: { previous: T; pinned: Stamp } | undefined
  let busy = false
  let failure = ''

  function reset() {
    draft = undefined
    failure = ''
    busy = false
    box.open = false
  }
  function refresh(value: T) {
    const next = setting.read()
    const conflict = draft && (!setting.same(draft.previous, value) || !current(host.snapshot!, draft.pinned))
    const invalid = setting.error(next)
    write(alert, conflict ? t('editConflict') : invalid || failure)
    const disabled = busy || !connected(host)
    for (const input of inputs) input.disabled = disabled
    cancel.disabled = busy
    submit.disabled = disabled || !!conflict || !!invalid || setting.same(next, value)
    write(submit, t(busy ? 'saving' : 'save'))
  }
  function show(selected: Machine) {
    const value = setting.value(selected)
    if (host?.id !== selected.id || !selected.snapshot || (draft && value === undefined)) reset()
    host = selected
    if (value === undefined) {
      write(alert, '')
      for (const input of inputs) { input.value = ''; input.disabled = true }
      cancel.disabled = false
      submit.disabled = true
      write(submit, t('save'))
      return
    }
    if (!draft) setting.fill(value)
    refresh(value)
  }
  form.oninput = () => {
    if (inputs[0].disabled) return
    const value = setting.value(host)!
    draft ??= { previous: structuredClone(value), pinned: stamp(host.snapshot) }
    failure = ''
    refresh(value)
  }
  cancel.onclick = () => { reset(); show(host) }
  form.onsubmit = async event => {
    event.preventDefault()
    if (!draft || submit.disabled) return
    const pending = draft
    busy = true
    show(host)
    const change = { ...setting.change(pending.previous, setting.read()), ...pending.pinned }
    let message = ''
    try {
      const result = await save({ machine: host.id, change })
      if (!result.ok) message = result.message
    } catch { message = t('uncertain') }
    if (draft !== pending) return
    failure = message
    busy = false
    if (failure) return show(host)
    reset()
    done(host.name + ' · ' + t('changed'))
  }
  return show
}

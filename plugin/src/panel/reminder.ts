import { validIntervalMinutes, connected, type Machine } from '../protocol.ts'
import type { Interval } from '../preferences.ts'
import { limits } from '../constants.ts'
import { t } from '../messages.ts'
import { find, write } from './dom.ts'
import { whole } from './setting.ts'
import { editStamp } from './labels.ts'

function lastEdit(machine: Machine) {
  const status = machine.snapshot?.status
  const stamp = editStamp(status?.reminder_author, status?.reminder_at)
  return stamp && [machine.name, stamp].join(' · ')
}

export function reminderControl(doc: Document, machines: () => Machine[], now = Date.now) {
  const field = find<HTMLInputElement>(doc, '#reminderMinutes')
  const status = find(doc, '#reminderStatus')
  const intervalOf = (m: Machine) => m.snapshot?.status.reminder_minutes
  let observed = new Map<string, number | undefined>()
  let initial = ''
  let changed = false
  field.oninput = () => { changed = true }

  function load(saved?: Interval) {
    const rows = machines()
    observed = new Map(rows.map(m => [m.id, intervalOf(m)]))
    const values = new Set(rows.map(intervalOf).filter(Boolean))
    const pending = rows.filter(m => !connected(m) || intervalOf(m) !== saved?.minutes)
    const unsupported = rows.filter(m => connected(m) && (!intervalOf(m) || !m.snapshot?.status.mode))
    const conflicts = pending.filter(m => m.reminderConflict)
    const names = (items: Machine[]) => items.map(m => m.name).join(', ')
    find(doc, '#reminder').hidden = !saved && !values.size
    initial = saved ? String(saved.minutes) : values.size === 1 ? String([...values][0]) : ''
    field.value = initial
    changed = false
    let note = values.size > 1 ? t('reminderMixed') : ''
    if (saved && pending.length) note = t('reminderPending', names(pending))
    if (saved && conflicts.length) note = t('reminderConflict', names(conflicts))
    if (unsupported.length) note = t('reminderUpgrade', names(unsupported))
    write(status, note)
    write(find(doc, '#reminderStamp'), rows.map(lastEdit).filter(Boolean).join('\n'))
  }
  function read(saved?: Interval) {
    if (!changed && field.value === initial) return saved
    const minutes = whole(field)
    if (!validIntervalMinutes(minutes)) return t('invalidReminder', limits.maxIntervalMinutes)
    if (machines().some(m => observed.has(m.id) && m.snapshot && observed.get(m.id) !== m.snapshot.status.reminder_minutes)) {
      return t('changedSettings')
    }
    return { minutes, at: now() }
  }
  return { load, read }
}

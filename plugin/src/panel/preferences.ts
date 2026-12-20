import { reminderControl } from './reminder.ts'
import { validIntervalMinutes, type Machine, type Save } from '../protocol.ts'
import { marginPreferences } from './margin.ts'
import { limits } from '../constants.ts'
import { levels } from '../levels.ts'
import { t } from '../messages.ts'
import { preferenceKey, preferences } from '../preferences.ts'
import { button, find, write } from './dom.ts'
import { whole } from './setting.ts'

type Values = ReturnType<typeof preferences>
type Storage = { get(): Promise<Record<string, unknown>>; set(key: string, value: Values | boolean): Promise<void> }

function priorityRows(root: HTMLElement) {
  function add(name = '', value = '') {
    const row = root.ownerDocument.createElement('div')
    row.className = 'prefRow'
    const text = root.ownerDocument.createElement('input')
    text.className = 'prefName'
    text.setAttribute('aria-label', t('levelName'))
    text.value = name
    const amount = root.ownerDocument.createElement('input')
    amount.className = 'prefValue'
    amount.type = 'number'
    amount.step = '1'
    amount.setAttribute('aria-label', t('levelValue'))
    amount.value = value
    row.append(text, amount)
    const remove = button(row, '×', () => row.remove())
    remove.title = t('clear')
    remove.setAttribute('aria-label', remove.title)
    root.append(row)
    return text
  }
  function load(input: string) {
    root.replaceChildren()
    for (const { name, value } of levels(input)) add(name, String(value))
  }
  function read() {
    const options = []
    for (const row of root.children) {
      const name = find<HTMLInputElement>(row, '.prefName').value.trim()
      const amount = find<HTMLInputElement>(row, '.prefValue').value
      if (!name || !amount || /[,=]/.test(name)) return
      options.push(amount + '=' + name)
    }
    return options.join(',')
  }
  return { add, load, read }
}

function controls(doc: Document) {
  const names = priorityRows(find(doc, '#levels'))
  const warn = find<HTMLInputElement>(doc, '#waitWarningsEnabled')
  const threshold = find<HTMLInputElement>(doc, '#waitWarningMinutes')
  warn.onchange = () => { threshold.disabled = !warn.checked }
  const here = find<HTMLInputElement>(doc, '#portHere')
  const peer = find<HTMLInputElement>(doc, '#portPeer')
  const legacy = find(doc, '#legacySettings')
  const defaults = () => levels().map(item => item.value + '=' + item.name).join(',')
  find(doc, '#addLevel').onclick = () => names.add().focus()
  find(doc, '#resetLevels').onclick = () => names.load('')
  function load(data: Values, managed: boolean) {
    legacy.hidden = managed
    warn.checked = data.waitWarning.enabled
    threshold.disabled = !warn.checked
    threshold.value = String(data.waitWarning.minutes)
    names.load(data.priorityLevels)
    for (const [field, port] of [[here, data.localPort], [peer, data.peerPort]] as const) {
      field.value = String(port || '')
      field.placeholder = t('autoPort')
    }
  }
  function read(previous: Values) {
    const entered = whole(threshold)
    if (warn.checked && !validIntervalMinutes(entered)) {
      threshold.focus()
      return t('waitThreshold') + ' · ' + t('invalidReminder', limits.maxIntervalMinutes)
    }
    const minutes = validIntervalMinutes(entered) ? entered : previous.waitWarning.minutes
    const waitWarning = { enabled: warn.checked, minutes }
    const selected = names.read()
    if (!selected || !levels(selected).length) return t('levelsHelp')
    const priorityLevels = selected === defaults() ? '' : selected
    if (legacy.hidden) return { ...previous, priorityLevels, waitWarning }
    const localPort = Number(here.value)
    const peerPort = Number(peer.value)
    if (![localPort, peerPort].every(n => Number.isInteger(n) && n >= 0 && n <= limits.maxPort)) return t('invalidPort')
    return { priorityLevels, localPort, peerPort, waitWarning }
  }
  return { load, read }
}

export function panelPreferences(doc: Document, store: Storage, managed: () => boolean, refresh: () => void,
                                 machines: () => Machine[] = () => [], persist?: Save) {
  const interval = reminderControl(doc, machines)
  const margins = marginPreferences(doc, machines, persist)
  const launch = find<HTMLButtonElement>(doc, '#customize')
  const dialog = find<HTMLDialogElement>(doc, '#preferences')
  const form = find<HTMLFormElement>(doc, '#preferenceForm')
  const error = find(doc, '#preferenceError')
  const save = find<HTMLButtonElement>(doc, '#savePreferences')
  const fields = find<HTMLFieldSetElement>(doc, '#preferenceFields')
  const notices = find(doc, '#desktopNotices')
  const toggle = find<HTMLInputElement>(doc, '#humanNotifications')
  const edit = controls(doc)
  let original: Values
  let enabled: unknown
  launch.onclick = async () => {
    launch.disabled = true
    write(error, '')
    try {
      const settings = await store.get()
      original = preferences(settings)
      enabled = settings.humanNotifications
      notices.hidden = typeof enabled !== 'boolean'
      toggle.checked = enabled === true
      edit.load(original, managed())
      interval.load(original.reminder)
      margins.load()
      save.disabled = fields.hidden = false
    } catch {
      write(error, t('settingsError'))
      save.disabled = fields.hidden = true
    }
    launch.disabled = false
    dialog.showModal()
  }
  find(doc, '#cancelPreferences').onclick = () => dialog.close()
  dialog.oncancel = event => { if (form.inert) event.preventDefault() }
  form.onsubmit = async event => {
    event.preventDefault()
    if (form.inert || save.disabled) return
    const values = edit.read(original)
    if (typeof values === 'string') return write(error, values)
    const reminder = interval.read(original.reminder)
    if (typeof reminder === 'string') return write(error, reminder)
    const options = preferences({ ...values, reminder })
    form.inert = true
    try {
      const settings = await store.get()
      const current = preferences(settings)
      if (JSON.stringify(original) !== JSON.stringify(current) || enabled !== settings.humanNotifications) {
        return write(error, t('changedSettings'))
      }
      const failure = await margins.apply()
      if (failure) return write(error, failure)
      const changed = !notices.hidden && toggle.checked !== enabled
      if (!changed || JSON.stringify(options) !== JSON.stringify(current)) {
        await store.set(preferenceKey, options)
        original = options
      }
      if (changed) await store.set('humanNotifications', toggle.checked)
      dialog.close()
      refresh()
    } catch {
      write(error, t('settingsError'))
    } finally { form.inert = false }
  }
}

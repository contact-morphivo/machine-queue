import { test, type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { panelDOM } from './dom.fixture.ts'
import { find } from './dom.ts'
import { panelPreferences } from './preferences.ts'
import { preferenceKey, preferences } from '../preferences.ts'
import { t } from '../messages.ts'
import { machine } from '../queue.fixture.ts'

test('a machine conflict keeps the settings dialog open and preserves other fields', async ctx => {
  const { doc, get, click } = panelDOM(ctx)
  const m = machine()
  Object.assign(m.snapshot!.status, { mode: 'priority', uncertainty_defaults: { percent: 20, minimum_seconds: 30 } })
  const saved: unknown[] = []
  panelPreferences(doc, { async get() { return {} }, async set(k, v) { saved.push([k, v]) } },
    () => true, () => {}, () => [m], async () => ({ ok: false, message: 'Conflict' }))
  click('#customize')
  await Promise.resolve()
  const percent = find<HTMLInputElement>(doc, '#marginRows input')
  assert.match(get('.percentLabel').textContent!, /Margines/)
  percent.value = '15'
  const form = find<HTMLFormElement>(doc, '#preferenceForm')
  await form.onsubmit!.call(form, new doc.defaultView!.SubmitEvent('submit'))
  assert.match(get('#preferenceError').textContent!, /Windows.*Conflict/)
  assert.equal(percent.value, '15')
  assert.deepEqual(saved, [])
})

function editor(ctx: TestContext, fields: Record<string, unknown> = {}, standalone = false) {
  const { doc, get, click } = panelDOM(ctx)
  const writes: unknown[] = []
  let denied = false
  let refreshed = 0
  const settings = {
    async get() {
      if (denied) throw Error('unavailable')
      return fields
    },
    async set(key: string, value: unknown) {
      writes.push(value)
      fields[key] = value
    }
  }
  const host = machine()
  Object.assign(host.snapshot!.status, { mode: 'priority', reminder_minutes: 10 })
  panelPreferences(doc, settings, () => standalone, () => { refreshed++ }, () => [host])
  const input = (query: string) => find<HTMLInputElement>(doc, query)
  const rows = () => doc.querySelectorAll('#levels .prefRow').length
  const open = () => get('#customize').onclick!.call(get('#customize'), new doc.defaultView!.PointerEvent('click'))
  const save = () => get('#preferenceForm').onsubmit!.call(get('#preferenceForm'), new doc.defaultView!.SubmitEvent('submit'))
  const dialog = find<HTMLDialogElement>(doc, '#preferences')
  return { doc, input, get, open, rows, click, save, dialog, writes, settings, deny() { denied = true }, refreshed: () => refreshed }
}

test('open edits typed rows, restores translated defaults and migrates legacy names and ports atomically', async ctx => {
  const fields = { priorityLevels: '3=Quick', estimatedMinutes: 'Build=2.5', localPort: 8001 }
  const p = editor(ctx, fields)
  await p.open()
  assert.ok(p.dialog.open)
  assert.equal(p.rows(), 1)
  assert.equal(p.input('#levels .prefName').value, 'Quick')
  assert.ok(!p.doc.querySelector('#durations, #addDuration'))
  assert.equal(p.input('#portHere').value, '8001')
  assert.equal(p.input('#portPeer').value, '')
  p.click('#addLevel')
  p.input('#levels .prefRow:last-child .prefName').value = 'Special'
  p.input('#levels .prefRow:last-child .prefValue').value = '-5'
  p.input('#portHere').value = ''
  p.input('#portPeer').value = '8002'
  await p.save()
  assert.equal(p.dialog.open, false)
  assert.equal(p.refreshed(), 1)
  assert.deepEqual(p.writes, [{ priorityLevels: '3=Quick,-5=Special', waitWarning: { enabled: true, minutes: 20 },
    localPort: 0, peerPort: 8002 }])
  await p.open()
  p.click('#resetLevels')
  assert.equal(p.rows(), 3)
  assert.equal(p.input('#levels .prefName').value, t('low'))
  await p.save()
  assert.equal(preferences(fields).priorityLevels, '')
  assert.ok(preferenceKey in fields)
})

test('wait warnings can be adjusted, disabled and restored without editing the shared reminder', async ctx => {
  const fields: Record<string, unknown> = {}
  const p = editor(ctx, fields)
  await p.open()
  const enabled = p.input('#waitWarningsEnabled')
  const minutes = p.input('#waitWarningMinutes')
  assert.ok(enabled.checked && !minutes.disabled)
  assert.equal(minutes.value, '20')
  for (const bad of ['', '0', '-1', '1.2', '1441']) {
    minutes.value = bad
    await p.save()
    assert.match(p.get('#preferenceError').textContent!, /1440/)
    assert.equal(p.writes.length, 0)
  }
  minutes.value = '32'
  await p.save()
  await p.open()
  assert.equal(minutes.value, '32')
  p.click('#waitWarningsEnabled')
  assert.ok(minutes.disabled)
  await p.save()
  assert.deepEqual(preferences(fields).waitWarning, { enabled: false, minutes: 32 })
  await p.open()
  assert.ok(!enabled.checked && minutes.disabled)
  p.click('#waitWarningsEnabled')
  assert.ok(!minutes.disabled)
  assert.equal(minutes.value, '32')
  await p.save()
  assert.deepEqual(preferences(fields).waitWarning, { enabled: true, minutes: 32 })
  assert.equal(preferences(fields).reminder, undefined)
  await p.open()
  minutes.value = '15'
  p.click('#waitWarningsEnabled')
  await p.save()
  assert.deepEqual(preferences(fields).waitWarning, { enabled: false, minutes: 15 })
  await p.open()
  p.click('#waitWarningsEnabled')
  minutes.value = ''
  p.click('#waitWarningsEnabled')
  await p.save()
  assert.deepEqual(preferences(fields).waitWarning, { enabled: false, minutes: 15 })
})

test('the service owns discovery and estimates, changing panel values never changes those settings', async ctx => {
  const fields = { localPort: 8000, estimatedMinutes: 'Check=3' }
  const p = editor(ctx, fields, true)
  await p.open()
  assert.equal(p.get('#legacySettings').hidden, true)
  p.input('#portHere').value = '123'
  p.input('#levels .prefName').value = 'Later'
  p.click('#levels .prefRow:last-child button')
  await p.save()
  assert.equal(preferences(fields).localPort, 8000)
  assert.ok(!('estimatedMinutes' in preferences(fields)))
  assert.equal(preferences(fields).priorityLevels, '-1=Later,0=' + t('normal'))
  await p.open()
  p.click('#cancelPreferences')
  assert.equal(p.dialog.open, false)
  assert.equal(p.writes.length, 1)
})

test('only an explicit interval edit can schedule an update and it survives other preference changes', async ctx => {
  const fields: Record<string, unknown> = { humanNotifications: true }
  const p = editor(ctx, fields)
  await p.open()
  const minutes = p.input('#reminderMinutes')
  assert.equal(minutes.value, '10')
  minutes.value = '0'
  await p.save()
  assert.ok(p.dialog.open && p.get('#preferenceError').textContent)
  assert.equal(p.writes.length, 0)
  p.click('#cancelPreferences')
  await p.open()
  p.input('.prefName').value = 'Deferred'
  await p.save()
  assert.equal(preferences(fields).reminder, undefined)
  await p.open()
  minutes.value = '25'
  p.click('#humanNotifications')
  await p.save()
  const saved = preferences(fields).reminder
  assert.equal(saved?.minutes, 25)
  assert.equal(fields.humanNotifications, false)
  await p.open()
  assert.equal(minutes.value, '25')
  p.click('#resetLevels')
  await p.save()
  assert.deepEqual(preferences(fields).reminder, saved)
  await p.open()
  p.click('#humanNotifications')
  await p.save()
  assert.deepEqual(p.writes.slice(-2), [preferences(fields), true])
})

test('desktop notifications mirror the host switch, respect concurrent changes and hide on peers', async ctx => {
  const fields: Record<string, unknown> = { humanNotifications: true }
  const p = editor(ctx, fields)
  await p.open()
  assert.equal(p.get('#desktopNotices').hidden, false)
  assert.equal(p.input('#humanNotifications').checked, true)
  p.click('#humanNotifications')
  await p.save()
  assert.equal(fields.humanNotifications, false)
  assert.deepEqual(p.writes, [false])
  await p.open()
  assert.equal(p.input('#humanNotifications').checked, false)
  fields.humanNotifications = true
  await p.save()
  assert.equal(p.get('#preferenceError').textContent, t('changedSettings'))
  assert.deepEqual(p.writes, [false])
  p.click('#cancelPreferences')
  delete fields.humanNotifications
  await p.open()
  assert.equal(p.get('#desktopNotices').hidden, true)
})

test('invalid input, a concurrent change and a lost settings connection preserve the draft', async ctx => {
  const fields: Record<string, unknown> = {}
  const p = editor(ctx, fields)
  await p.open()
  p.input('#levels .prefName').value = t('normal')
  const error = async (label: Parameters<typeof t>[0]) => {
    await p.save()
    assert.equal(p.get('#preferenceError').textContent, t(label))
    assert.ok(p.dialog.open)
    assert.equal(p.writes.length, 0)
  }
  await error('levelsHelp')
  p.input('#levels .prefName').value = 'Invalid,0=Other'
  await error('levelsHelp')
  p.click('#resetLevels')
  p.input('#portHere').value = '65536'
  await error('invalidPort')
  p.input('#portHere').value = ''
  fields.localPort = 8000
  await error('changedSettings')
  p.deny()
  await error('settingsError')
  p.click('#cancelPreferences')
  await p.open()
  assert.equal(p.get('#preferenceError').textContent, t('settingsError'))
  assert.ok(p.input('#savePreferences').disabled)
  p.click('#cancelPreferences')
})

test('empty priority choices cannot masquerade as the default list, unsafe labels remain text', async ctx => {
  const p = editor(ctx, { priorityLevels: '1=<i>one</i>', estimatedMinutes: ' broken ' })
  await p.open()
  assert.equal(p.doc.querySelector('#levels i'), null)
  assert.equal(p.input('#levels .prefName').value, '<i>one</i>')
  p.click('#levels button')
  await p.save()
  assert.equal(p.get('#preferenceError').textContent, t('levelsHelp'))
  assert.equal(p.writes.length, 0)
})

test('a pending save ignores repeated input and prevents Escape until the settings store replies', async ctx => {
  const p = editor(ctx)
  await p.open()
  const cancel = () => {
    const request = new p.doc.defaultView!.Event('cancel', { cancelable: true })
    p.dialog.oncancel!.call(p.dialog, request)
    return request.defaultPrevented
  }
  assert.equal(cancel(), false)
  const active = p.save()
  await p.save()
  assert.equal(cancel(), true)
  await active
  assert.equal(p.writes.length, 1)
  await p.open()
  p.settings.set = async () => { throw Error('rejected') }
  await p.save()
  assert.ok(p.dialog.open)
  assert.equal(p.get('#preferenceError').textContent, t('settingsError'))
})

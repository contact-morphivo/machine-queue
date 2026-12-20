import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { machine } from '../queue.fixture.ts'
import { find } from './dom.ts'
import { panelDOM } from './dom.fixture.ts'
import { reminderControl } from './reminder.ts'

test('a concurrent service edit cannot be overwritten by a stale settings form', ctx => {
  const { doc } = panelDOM(ctx)
  const host = machine()
  const state = host.snapshot!.status
  Object.assign(state, { mode: 'priority', reminder_minutes: 10 })
  const form = reminderControl(doc, () => [host], () => 18000)
  form.load()
  state.reminder_minutes = 30
  assert.equal(form.read(), undefined)
  const input = find<HTMLInputElement>(doc, '#reminderMinutes')
  input.value = '15'
  assert.equal(typeof form.read(), 'string')
  form.load()
  input.value = '15'
  assert.deepEqual(form.read(), { minutes: 15, at: 18000 })
})

test('one interval in Panel settings shows mixed queues and validates an explicit edit', ctx => {
  const { doc, get } = panelDOM(ctx)
  const hosts = [machine(), machine('local')]
  for (const host of hosts) host.snapshot!.status.mode = 'priority'
  const editor = reminderControl(doc, () => hosts)
  const input = find<HTMLInputElement>(doc, '#preferences #reminderMinutes')
  assert.equal(doc.querySelector('#overview #reminder'), null)
  editor.load()
  assert.ok(get('#reminder').hidden)
  hosts[0].snapshot!.status.reminder_minutes = 10
  editor.load()
  assert.equal(input.value, '10')
  assert.match(get('#reminderStatus').textContent!, /Mac/)
  assert.equal(get('#reminderStamp').textContent, '')
  Object.assign(hosts[0].snapshot!.status, { reminder_author: 'Operator', reminder_at: 300 })
  hosts[1].snapshot!.status.reminder_minutes = 5
  editor.load()
  assert.match(get('#reminderStamp').textContent!, /Windows.*Operator/)
  assert.equal(input.value, '')
  assert.ok(get('#reminderStatus').textContent)
  assert.equal(editor.read(), undefined)
  for (const bad of ['', '0', '-1', '1.5', '7e1', '1441']) {
    input.value = bad
    input.dispatchEvent(new doc.defaultView!.Event('input'))
    assert.equal(typeof editor.read(), 'string')
  }
  input.value = '7'
  const saved = editor.read()
  assert.ok(saved && typeof saved !== 'string')
  assert.equal(saved.minutes, 7)
  editor.load(saved)
  assert.equal(editor.read(saved), saved)
  assert.match(get('#reminderStatus').textContent!, /Windows/)
  hosts[0].reminderConflict = true
  editor.load(saved)
  assert.ok(get('#reminderStatus').textContent)
  hosts.forEach(m => { m.snapshot!.status.reminder_minutes = 7 })
  editor.load(saved)
  assert.equal(get('#reminderStatus').textContent, '')
})

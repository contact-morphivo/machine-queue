import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { job, machine } from '../queue.fixture.ts'
import { panelDOM } from './dom.fixture.ts'
import { priorityEditor } from './priority.ts'
import { find } from './dom.ts'
import type { Priority, Result } from '../protocol.ts'

test('selection never sends a write before confirmation and preserves an unmapped current priority', async context => {
  const { get, doc, click } = panelDOM(context)
  const writes: Priority[] = []
  const messages: string[] = []
  const editor = priorityEditor(doc, async r => { writes.push(r); return { ok: true } }, m => messages.push(m))
  const m = machine()
  const select = find<HTMLSelectElement>(doc, '#value')
  editor.open(m, job)
  assert.equal(get('#priority').tagName, 'FORM')
  assert.equal(get('#priority').hidden, true)
  assert.equal(select.options.length, 4)
  assert.equal(select.value, '-3')
  assert.equal(select.options[0].textContent, 'Poza listą · -3')
  assert.ok(select.options[0].disabled)
  select.dispatchEvent(new doc.defaultView!.Event('change'))
  assert.match(get('#validation').textContent!, /inny/)
  select.value = '1'
  select.dispatchEvent(new doc.defaultView!.Event('change'))
  editor.update(m)
  assert.match(get('#summary').textContent!, /-3 → Wysoki/)
  click('#cancel')
  assert.deepEqual(writes, [])
  editor.open(m, job)
  select.value = '0'
  select.dispatchEvent(new doc.defaultView!.Event('change'))
  assert.equal(writes.length, 0)
  click('#confirm')
  await Promise.resolve()
  assert.deepEqual(writes, [{ machine: m.id, ticket: job.ticket, pid: job.pid, since: job.since, previous: -3, priority: 0 }])
  assert.match(messages[0], /Zapisano/)
})

test('custom levels, changes while reviewing and invalidated drafts', context => {
  const { doc, click } = panelDOM(context)
  const editor = priorityEditor(doc, () => assert.fail(), assert.fail)
  const select = find<HTMLSelectElement>(doc, '#value')
  const confirm = find<HTMLButtonElement>(doc, '#confirm')
  const m = { ...machine(), priorityLevels: '-3=A, 0=B' }
  editor.open(m, job)
  assert.equal(select.options.length, 2)
  select.value = '0'
  select.dispatchEvent(new doc.defaultView!.Event('change'))
  editor.update({ ...m, priorityLevels: '0=C' })
  assert.ok(confirm.disabled)
  click('#cancel')
  editor.open(m, job)
  editor.update()
  assert.ok(confirm.disabled)
  click('#cancel')
  editor.open(m, { ...job, priority: null })
  assert.ok(find(doc, '#priority').hidden)
})

test('one submission while saving and explicit server or network failures', async context => {
  const { doc, click } = panelDOM(context)
  const messages: string[] = []
  const deferred = Promise.withResolvers<Result>()
  let calls = 0
  const editor = priorityEditor(doc, () => ++calls === 1 ? deferred.promise : Promise.reject(), m => messages.push(m))
  const submit = () => {
    editor.open(machine(), job)
    const select = find<HTMLSelectElement>(doc, '#value')
    select.value = '0'
    select.dispatchEvent(new doc.defaultView!.Event('change'))
    click('#confirm')
    click('#confirm')
    click('#confirm')
  }
  submit()
  assert.equal(calls, 1)
  deferred.resolve({ ok: false, message: 'Conflict' })
  await deferred.promise
  assert.deepEqual(messages, ['Conflict'])
  submit()
  await Promise.resolve()
  assert.match(messages[1], /potwierdzenia/)
})

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { estimateEditor } from './estimate.ts'
import { panelDOM } from './dom.fixture.ts'
import { machine, job } from '../queue.fixture.ts'
import type { Report, Update } from '../protocol.ts'
import { find } from './dom.ts'

test('a pending conditional edit cannot be resubmitted or redirected to a different ticket', async t => {
  const { doc, get, click } = panelDOM(t)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const updates: Update[] = []
  const editor = estimateEditor(doc, async () => assert.fail(), () => {}, async update => {
    updates.push(update)
    await pending
    return { ok: true }
  })
  const host = machine()
  Object.assign(host.snapshot!.status, { mode: 'priority', uncertainty_defaults: { percent: 20, minimum_seconds: 30 } })
  editor.open(host, { ...job, estimate_seconds: 90 })
  click('#applyTime')
  editor.open(host, { ...job, ticket: 15 })
  const form = find<HTMLFormElement>(doc, '#estimate')
  form.onsubmit!.call(form, new doc.defaultView!.SubmitEvent('submit'))
  assert.equal(updates.length, 1)
  assert.match(get('#which').textContent!, /#14/)
  release()
  await pending
})

test('invalid margins keep a draft open and a valid edit commits duration and margin together', async t => {
  const { doc, get, click } = panelDOM(t)
  const updates: Update[] = []
  const editor = estimateEditor(doc, async () => ({ ok: false, message: 'local' }), () => {},
    async change => { updates.push(change); return { ok: true } })
  const host = machine()
  Object.assign(host.snapshot!.status, { mode: 'priority', uncertainty_defaults: { percent: 20, minimum_seconds: 30 } })
  editor.open(host, { ...job, estimate_seconds: 120, uncertainty: '30%' })
  assert.ok(!get('#marginFields').hidden)
  const value = find<HTMLInputElement>(doc, '#marginAmount')
  value.value = '101'
  click('#applyTime')
  assert.match(get('#timeError').textContent!, /100/)
  assert.equal(updates.length, 0)
  value.value = '25'
  click('#applyTime')
  await Promise.resolve()
  assert.deepEqual(updates, [{ machine: host.id, change: { action: 'estimate', ticket: job.ticket, pid: job.pid,
    estimate_seconds: 120, previous: 120, uncertainty: '25%', previous_uncertainty: '30%' } }])
})

test('converts minutes to seconds and clears an explicit estimate without changing priority', async t => {
  const { doc, get, click } = panelDOM(t)
  const data: Report[] = []
  const messages: string[] = []
  const editor = estimateEditor(doc, async r => { data.push(r); return { ok: true } }, s => messages.push(s))
  const m = machine()
  const input = find<HTMLInputElement>(doc, '#minutes')
  const editorForm = find<HTMLFormElement>(doc, '#estimate')
  editor.open(m, job)
  assert.ok(!editorForm.hidden)
  assert.equal(editorForm.parentElement?.id, 'timeline')
  assert.equal(doc.querySelectorAll('dialog[open]').length, 0)
  input.value = 'zero'
  click('#applyTime')
  assert.match(get('#timeError').textContent!, /minut/)
  input.value = '1,5'
  click('#applyTime')
  await Promise.resolve()
  assert.deepEqual(data, [{ ticket: 14, pid: job.pid, machine: m.id, estimate_seconds: 90 }])
  assert.ok(editorForm.hidden)
  assert.equal(messages.length, 1)
  editor.open(m, { ...job, estimate_seconds: 60 })
  assert.equal(input.value, '1')
  click('#clearTime')
  await Promise.resolve()
  assert.equal(data.at(-1)?.estimate_seconds, null)
  editor.open(m, job)
  click('#cancelTime')
  assert.ok(editorForm.hidden)
  assert.equal(data.length, 2)
})

test('the card editor stays with its own job and drops a stale draft when the user changes hosts', t => {
  const { get, doc } = panelDOM(t)
  const editor = estimateEditor(doc, async () => ({ ok: true }), () => {})
  const host = machine()
  const card = doc.createElement('article')
  get('#waiting').append(card)
  editor.open(host, { ...job, history_seconds: 90, history_samples: 4 }, card)
  const form = get('#estimate')
  assert.ok(form.parentElement === card)
  assert.equal(find<HTMLInputElement>(form, '#minutes').value, '1')
  assert.equal(find<HTMLInputElement>(form, '#seconds').value, '30')
  assert.match(get('#hintSource').textContent!, /4/)
  editor.update(machine('local'))
  assert.ok(form.hidden)
  assert.ok(!card.contains(form))
})

test('opens a job in whole minutes and seconds and sends its exact runtime back to the queue', async t => {
  const { get, doc, click } = panelDOM(t)
  const sent: unknown[] = []
  const editor = estimateEditor(doc, async () => assert.fail(), () => {}, async edit => {
    sent.push(edit)
    return { ok: true }
  })
  const host = machine()
  host.snapshot!.status.mode = 'shortest'
  editor.open(host, { ...job, estimate_seconds: 760, estimate_author: 'Runner' })
  assert.match(get('#hintSource').textContent!, /Runner/)
  const mins = find<HTMLInputElement>(doc, '#minutes')
  const secs = find<HTMLInputElement>(doc, '#seconds')
  assert.deepEqual([mins.value, secs.value], ['12', '40'])
  editor.update(host)
  click('#applyTime')
  await Promise.resolve()
  assert.deepEqual(sent, [{ machine: host.id, change: { action: 'estimate', ticket: job.ticket, pid: job.pid,
    previous: 760, estimate_seconds: 760 } }])
  editor.open(host, { ...job, estimate_seconds: 3600 })
  assert.deepEqual([mins.value, secs.value], ['60', '0'])
  editor.open(host, job)
  assert.deepEqual([mins.value, secs.value], ['', ''])
})

test('accepts a sub-minute job, rejects malformed or ambiguous values, and never saves zero', async t => {
  const { get, doc, click } = panelDOM(t)
  const data: Report[] = []
  const editor = estimateEditor(doc, async r => { data.push(r); return { ok: true } }, () => {})
  editor.open(machine(), { ...job, estimate_seconds: 59 })
  const mins = find<HTMLInputElement>(doc, '#minutes')
  const secs = find<HTMLInputElement>(doc, '#seconds')
  assert.deepEqual([mins.value, secs.value], ['0', '59'])
  for (const [minutes, seconds] of [['', ''], ['0', '0'], ['2', '60'], ['2', '-1'], ['2', '1.5'],
    ['4.5', '20'], ['999999999', '0'], ['-1', '0']]) {
    mins.value = minutes
    secs.value = seconds
    click('#applyTime')
    assert.ok(get('#timeError').textContent)
  }
  assert.equal(data.length, 0)
  mins.value = ''
  secs.value = '7'
  click('#applyTime')
  await Promise.resolve()
  assert.equal(data[0].estimate_seconds, 7)
})

test('a provider-owned estimate uses the original value and never falls back to a temporary hint', async t => {
  const { get, doc, click } = panelDOM(t)
  const sent: unknown[] = []
  const editor = estimateEditor(doc, async () => assert.fail(), () => {}, async edit => {
    sent.push(edit)
    return { ok: false, message: 'Conflict' }
  })
  const host = machine()
  host.snapshot!.status.mode = 'shortest'
  editor.open(host, { ...job, estimate_seconds: 90 })
  click('#clearTime')
  await Promise.resolve()
  assert.deepEqual(sent, [{ machine: host.id, change: { action: 'estimate', ticket: job.ticket, pid: job.pid,
    previous: 90, estimate_seconds: null } }])
  assert.equal(get('#timeError').textContent, 'Conflict')
})

test('an offline machine or reused ticket invalidates the form and failures are visible', async t => {
  const { get, doc, click } = panelDOM(t)
  const editor = estimateEditor(doc, async () => { throw new Error('test') }, assert.fail)
  const m = machine()
  editor.open(m, job)
  editor.update(m)
  find<HTMLInputElement>(doc, '#minutes').value = '2'
  click('#applyTime')
  await Promise.resolve()
  assert.match(get('#timeError').textContent!, /zapisać/)
  editor.update()
  assert.ok(find<HTMLButtonElement>(doc, '#applyTime').disabled)
  click('#cancelTime')
  editor.open(m, job)
  m.snapshot!.jobs.waiting[0].pid++
  editor.update(m)
  assert.ok(find<HTMLButtonElement>(doc, '#applyTime').disabled)
})

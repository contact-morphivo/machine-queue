import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { machine } from '../queue.fixture.ts'
import type { Result, Save, Update } from '../protocol.ts'
import { panelDOM } from './dom.fixture.ts'
import { manualActions } from './manual.ts'
import { machineView } from './view.ts'

function setup(ctx: TestContext, save: Save = () => assert.fail('Unexpected write')) {
  const { doc, get, click } = panelDOM(ctx)
  const host = machine()
  const state = host.snapshot!
  const job = state.jobs.running[0]
  Object.assign(job, { manual: true, can_end_manual: true, version: 4 })
  Object.assign(state.status, { mode: 'priority', instance: 'service' })
  const draw = machineView(doc, () => assert.fail(), () => assert.fail())
  let refreshed = 0
  const bind = manualActions(doc, save, () => { refreshed++ })
  const refresh = () => { draw(host); bind(host) }
  refresh()
  click('#running .disclosure')
  const key = (key: string) => get('#running .keepManual').dispatchEvent(
    new doc.defaultView!.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  return { doc, job, host, get, click, refresh, key, refreshed: () => refreshed }
}

test('a manual card keeps focus on the safe choice and never submits through Escape or collapse', ctx => {
  const { doc, get, click, key, refresh } = setup(ctx)
  click('#running .endManual')
  assert.equal(get('#running .endCheck').hidden, false)
  assert.equal(doc.activeElement, get('#running .keepManual'))
  assert.match(get('#running .endQuestion').textContent!, /#13.*Windows/)
  assert.match(get('#running .endWarning').textContent!, /niezapisane/i)
  refresh()
  key('Tab')
  assert.equal(get('#running .endCheck').hidden, false)
  key('Escape')
  assert.ok(get('#running .endCheck').hidden)
  assert.equal(doc.activeElement, get('#running .endManual'))
  assert.equal(get('#running .jobDetails').hidden, false)
  click('#running .endManual')
  click('#running .keepManual')
  assert.ok(get('#running .endCheck').hidden)
  click('#running .endManual')
  click('#running .disclosure')
  click('#running .disclosure')
  assert.ok(get('#running .endCheck').hidden)
  click('#running .confirmEnd')
})

test('one confirmation freezes the host, ticket, process and revision through a slow response', async ctx => {
  const writes: Update[] = []
  let resolve!: (value: Result) => void
  const { get, click, key, refresh, refreshed } = setup(ctx, request => {
    writes.push(request)
    return new Promise(finish => { resolve = finish })
  })
  click('#running .endManual')
  click('#running .confirmEnd')
  refresh()
  click('#running .confirmEnd')
  key('Escape')
  assert.equal((get('#running .keepManual') as HTMLButtonElement).disabled, true)
  assert.deepEqual(writes, [{ machine: 'peer', change: { action: 'end-manual', ticket: 13,
    pid: 441, since: 500, revision: 4, instance: 'service' } }])
  resolve({ ok: true })
  await Promise.resolve()
  assert.equal(refreshed(), 1)
  assert.match(get('#running .endStatus').textContent!, /Zlecono/)
  assert.ok((get('#running .endManual') as HTMLButtonElement).disabled)
})

test('the first failed poll, a new attempt or a changed revision invalidates confirmation', ctx => {
  const { host, job, click, get, refresh } = setup(ctx)
  for (const change of [{ pid: 41 }, { since: 700 }, { version: 6 }]) {
    click('#running .endManual')
    Object.assign(job, change)
    refresh()
    assert.ok(get('#running .endCheck').hidden)
  }
  click('#running .endManual')
  host.error = 'offline'
  refresh()
  assert.ok(get('#running .manualTools').hidden)
  delete host.error
  refresh()
  assert.ok(get('#running .endCheck').hidden)
  delete job.can_end_manual
  refresh()
  assert.ok(get('#running .manualTools').hidden)
})

test('the card reports failed and ambiguous writes without automatic retries', async ctx => {
  let writes = 0
  const { get, click, refreshed } = setup(ctx, async () => {
    if (++writes === 1) return { ok: false, message: 'Conflict' }
    throw new Error('lost')
  })
  for (const message of [/Conflict/, /Brak potwierdzenia/]) {
    click('#running .endManual')
    click('#running .confirmEnd')
    await Promise.resolve()
    assert.match(get('#running .endStatus').textContent!, message)
    assert.ok(get('#running .endCheck').hidden)
  }
  assert.equal(writes, 2)
  assert.equal(refreshed(), 2)
})

test('a late response never writes into a replacement card', async ctx => {
  const { get, click, refresh, job } = setup(ctx, async () => ({ ok: true }))
  click('#running .endManual')
  click('#running .confirmEnd')
  job.pid++
  refresh()
  await Promise.resolve()
  assert.equal(get('#running .endStatus').textContent, '')
})

import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { panelDOM } from './dom.fixture.ts'
import { find } from './dom.ts'
import { machine } from '../queue.fixture.ts'
import type { Save, Update } from '../protocol.ts'
import { headroomControl } from './headroom.ts'

const previous = { cpu_percent: 0, ram_gb: 0 }

function fixture(ctx: TestContext, save: Save = async () => ({ ok: true })) {
  const { doc, get, click } = panelDOM(ctx)
  const host = machine()
  Object.assign(host.snapshot!.status, { mode: 'priority', headroom: previous, queue_cores: 28, ram_floor_gb: 8 })
  const notes: string[] = []
  const render = headroomControl(doc, save, msg => notes.push(msg))
  const box = find<HTMLDetailsElement>(doc, '#headroom')
  const cpu = find<HTMLInputElement>(doc, '#keepCpu')
  const ram = find<HTMLInputElement>(doc, '#keepRam')
  const submit = () => find<HTMLFormElement>(doc, '#keep').onsubmit!(new doc.defaultView!.SubmitEvent('submit'))
  const edit = (value: string, gb: string) => {
    cpu.value = value
    ram.value = gb
    cpu.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }))
  }
  render(host)
  box.open = true
  return { render, host, get, box, click, submit, edit, cpu, ram, notes }
}

test('one host keeps the draft on refresh, submits both values together and shows the effective limits', async ctx => {
  const writes: Update[] = []
  const f = fixture(ctx, async update => { writes.push(update); return { ok: true } })
  assert.match(f.get('#capacityLeft').textContent!, /28.*8/)
  assert.match(f.get('#kept').textContent!, /0% CPU.*0 GB RAM/)
  f.host.snapshot!.status.headroom_author = 'Alex'
  f.render(f.host)
  assert.match(f.get('#kept').title, /Alex/)
  await f.submit()
  for (const value of ['', '22.5', '101', '-1', '1e1']) {
    f.edit(value, '8')
    await f.submit()
    assert.ok(f.get('#keepAlert').textContent)
  }
  f.edit('25', '12')
  f.render(f.host)
  assert.equal(f.cpu.value, '25')
  assert.equal(f.ram.value, '12')
  assert.equal(f.get('#keepAlert').textContent, '')
  await f.submit()
  assert.deepEqual(writes, [{ machine: f.host.id, change: { action: 'headroom', previous,
    headroom: { cpu_percent: 25, ram_gb: 12 } } }])
  assert.match(f.notes[0], /Windows/)
  assert.ok(!f.box.open)
  f.render(machine())
  assert.ok(!f.box.hidden)
  assert.ok(f.cpu.disabled && f.ram.disabled)
  assert.equal(f.cpu.value, '')
  assert.equal(f.ram.value, '')
  f.box.open = true
  f.render(machine())
  assert.ok(f.box.open)
  assert.match(f.get('#keepHelp').textContent!, /Windows/)
  f.edit('25', '8')
  await f.submit()
  assert.equal(writes.length, 1)
  f.render(f.host)
  assert.ok(!f.cpu.disabled && !f.ram.disabled)
})

test('stale or unavailable limits cannot be applied or carried over to a different machine', async ctx => {
  const f = fixture(ctx, async () => assert.fail('Unexpected write'))
  f.edit('50', '16')
  f.host.error = 'offline'
  f.render(f.host)
  assert.ok(f.cpu.disabled)
  await f.submit()
  delete f.host.error
  f.host.snapshot!.status.headroom = { cpu_percent: 100, ram_gb: 12 }
  f.host.snapshot!.status.queue_cores = 0
  f.render(f.host)
  assert.ok(f.get('#keepAlert').textContent)
  assert.match(f.get('#capacityLeft').textContent!, /0/)
  await f.submit()
  f.click('#keepCancel')
  assert.equal(f.cpu.value, '100')
  f.edit('0', '0')
  f.render({ ...f.host, id: 'local' })
  assert.ok(!f.box.open)
  assert.equal(f.ram.value, '12')
  f.render({ ...f.host, snapshot: null })
  assert.ok(f.box.hidden)
})

test('errors remain local to the editor and an old response never interrupts a different host', async ctx => {
  let calls = 0
  const f = fixture(ctx, async () => {
    calls++
    if (calls === 1) return { ok: false, message: 'Conflict' }
    if (calls === 2) throw Error()
    return { ok: true }
  })
  f.edit('100', '0')
  await f.submit()
  assert.equal(f.get('#keepAlert').textContent, 'Conflict')
  await f.submit()
  assert.ok(f.get('#keepAlert').textContent)
  const sent = f.submit()
  const duplicate = f.submit()
  f.render({ ...f.host, id: 'local' })
  await Promise.all([sent, duplicate])
  assert.equal(f.notes.length, 0)
  assert.equal(calls, 3)
})

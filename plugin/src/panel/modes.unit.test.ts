import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { panelDOM } from './dom.fixture.ts'
import { machine } from '../queue.fixture.ts'
import { find } from './dom.ts'
import { modeControl } from './modes.ts'
import type { Update } from '../protocol.ts'

function peers() {
  const pair = [machine(), machine('local')]
  pair[0].snapshot!.status.mode = 'priority'
  pair[1].snapshot!.status.mode = 'shortest'
  return pair
}

test('strict priority is opt-in and a change of host support invalidates a pending bulk confirmation', async ctx => {
  const { doc, get, click } = panelDOM(ctx)
  const hosts = peers()
  const sent: Update[] = []
  const render = modeControl(doc, async edit => { sent.push(edit); return { ok: true } }, () => {})
  const select = find<HTMLSelectElement>(doc, '#mode')
  const choice = () => find<HTMLOptionElement>(doc, '#mode option[value="strict"]')
  const choose = () => {
    select.value = 'strict'
    select.dispatchEvent(new doc.defaultView!.Event('change'))
  }
  const options = ['priority', 'strict', 'shortest', 'throughput']
  hosts[0].snapshot!.status.scheduling_modes = options
  render(hosts[0], hosts)
  assert.match(get('#mode option[value="priority"]').textContent!, /Zrównoważony/)
  assert.match(get('#modeInfo').textContent!, /czekanie/)
  assert.ok(!choice().disabled)
  click('#modeAll')
  assert.ok(choice().disabled)
  assert.match(choice().textContent!, /niedostępny/)
  choose()
  assert.ok(get('#modeDraft').hidden)
  hosts[1].snapshot!.status.scheduling_modes = options
  render(hosts[0], hosts)
  assert.equal(choice().textContent, 'Ścisły priorytet')
  choose()
  assert.match(get('#modeInfo').textContent!, /bez końca/)
  assert.equal(get('#modeDraft').hidden, false)
  delete hosts[1].snapshot!.status.scheduling_modes
  render(hosts[0], hosts)
  click('#modeApply')
  assert.equal(sent.length, 0)
  assert.ok(get('#modeDraft').hidden)
  hosts[1].snapshot!.status.scheduling_modes = options
  render(hosts[0], hosts)
  choose()
  await find<HTMLButtonElement>(doc, '#modeApply').onclick!(new doc.defaultView!.PointerEvent('click'))
  assert.deepEqual(sent.map(e => e.change), [{ action: 'mode', mode: 'strict', previous: 'priority' },
    { action: 'mode', mode: 'strict', previous: 'shortest' }])
})

test('a confirmed change snapshots all targets, reports partial failure and skips disconnected machines', async ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const list = peers()
  const sent: Update[] = []
  const notes: string[] = []
  const render = modeControl(doc, async update => {
    sent.push(update)
    if (update.machine === 'local') throw Error('unavailable')
    return { ok: true }
  }, note => notes.push(note))
  const select = find<HTMLSelectElement>(doc, '#mode')
  const choose = (value: string) => {
    select.value = value
    select.dispatchEvent(new doc.defaultView!.Event('change'))
  }
  list[0].snapshot!.status.mode_author = 'mcp:planner'
  render(list[0], list)
  assert.match(select.title, /mcp:planner/)
  assert.equal(select.value, 'priority')
  choose('shortest')
  assert.ok(!get('#modeDraft').hidden)
  click('#modeCancel')
  assert.ok(get('#modeDraft').hidden)
  assert.equal(sent.length, 0)
  click('#modeAll')
  assert.equal(select.value, '')
  assert.equal(select.title, '')
  choose('throughput')
  render(list[0], list)
  assert.equal(select.value, 'throughput')
  list[1].snapshot!.status.mode = 'priority'
  await find<HTMLButtonElement>(doc, '#modeApply').onclick!(new doc.defaultView!.PointerEvent('click'))
  assert.deepEqual(sent.map(r => r.change), [{ action: 'mode', mode: 'throughput', previous: 'priority' },
    { action: 'mode', mode: 'throughput', previous: 'shortest' }])
  assert.match(notes[0], /Windows.*Mac/)
  list[1].error = 'offline'
  render(list[0], list)
  choose('shortest')
  await find<HTMLButtonElement>(doc, '#modeApply').onclick!(new doc.defaultView!.PointerEvent('click'))
  assert.equal(sent.length, 3)
  assert.match(notes[1], /Mac/)
  render(list[1], list)
  assert.ok(select.disabled)
  const legacy = machine()
  render(legacy, [legacy])
  assert.ok(!get('#modeBar').hidden)
  assert.equal(select.value, '')
  assert.ok(select.disabled)
  assert.ok(!get('#upgradeMode').hidden)
  assert.match(get('#upgradeMode').textContent!, /Windows/)
  assert.ok(find<HTMLInputElement>(doc, '#modeAll').disabled)
  choose('throughput')
  assert.ok(get('#modeDraft').hidden)
  render({ ...legacy, snapshot: null }, [])
  assert.ok(get('#modeBar').hidden)
  render(list[0], list)
  assert.ok(get('#upgradeMode').hidden)
  assert.ok(!select.disabled)
})

test('bulk mode confirms once, skips unchanged hosts and displays a rejected write', async ctx => {
  const { doc, click } = panelDOM(ctx)
  const list = peers()
  const sent: Update[] = []
  const notes: string[] = []
  const render = modeControl(doc, async update => {
    sent.push(update)
    return { ok: false, message: 'Conflict' }
  }, note => notes.push(note))
  render(list[0], list)
  click('#modeAll')
  const confirm = () => find<HTMLButtonElement>(doc, '#modeApply').onclick!(new doc.defaultView!.PointerEvent('click'))
  const select = find<HTMLSelectElement>(doc, '#mode')
  await confirm()
  select.value = 'shortest'
  select.dispatchEvent(new doc.defaultView!.Event('change'))
  await confirm()
  await confirm()
  assert.deepEqual(sent.map(r => r.machine), ['peer'])
  assert.equal(notes.length, 1)
  assert.match(notes[0], /Windows.*Conflict.*Mac/)
})

test('a bulk change keeps the original host instance and revision if a server restarts during confirmation', async ctx => {
  const { doc, click } = panelDOM(ctx)
  const hosts = peers()
  hosts.forEach((m, i) => Object.assign(m.snapshot!.status, { instance: 'before-' + i, revision: i + 1 }))
  const edits: Update[] = []
  const render = modeControl(doc, async edit => { edits.push(edit); return {ok:false,message:'Stale'} }, () => {})
  render(hosts[0],hosts)
  click('#modeAll')
  const select = find<HTMLSelectElement>(doc, '#mode')
  select.value='throughput'
  select.dispatchEvent(new doc.defaultView!.Event('change'))
  hosts[1].snapshot!.status.instance = 'fresh'
  render(hosts[0],hosts)
  click('#modeApply')
  await Promise.resolve()
  assert.deepEqual(edits.map(e => [e.change.instance,e.change.revision]),[['before-0',1],['before-1',2]])
})

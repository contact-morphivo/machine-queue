import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { job, sample } from '../queue.fixture.ts'
import { setLanguage } from '../messages.ts'
import { panelDOM } from './dom.fixture.ts'
import { accessNote, renderAccess, renderHuman, upcomingStart } from './access.ts'

test('a clock marks a planned step and a person marks a live request independently of access', ctx => {
  const { doc } = panelDOM(ctx)
  const chart = doc.createElement('button')
  const state = sample()
  const item = state.jobs.waiting[0]
  item.human_prompt = { en: 'Check the preview' }
  const draw = (running: boolean) => renderAccess(chart, item, { label: '#14', running, state })
  item.window = true
  assert.equal(draw(false), undefined)
  assert.equal(draw(true), undefined)
  assert.equal(chart.querySelector('use')!.getAttribute('href'), '#group')
  item.manual = true
  item.window = false
  assert.equal(draw(false), 'Zaplanowano mój udział')
  assert.match(chart.title, /Współdzielone.*Check the preview/)
  assert.match(chart.title, /Priorytet bazowy -3/)
  assert.equal(chart.dataset.priority, '-3')
  assert.equal(chart.querySelector('.humanFlag use')!.getAttribute('href'), '#plannedPerson')
  item.estimated_start = state.status.sampled_at + 100
  assert.equal(upcomingStart(state, item), item.estimated_start)
  item.retry_state = 'waiting'
  assert.equal(upcomingStart(state, item), undefined)
  item.retry_state = null
  assert.match(draw(false)!, /~\d\d:\d\d/)
  state.status.paused = true
  assert.doesNotMatch(draw(false)!, /~/)
  state.status.paused = false
  state.status.relative_after = [13]
  assert.doesNotMatch(draw(false)!, /~/)
  state.status.relative_after = []
  item.estimated_start = state.status.sampled_at - 1
  assert.doesNotMatch(draw(false)!, /~/)
  assert.equal(renderHuman(chart, state, item, true)?.caption, 'Czeka na mnie')
  assert.equal(chart.querySelector('.humanFlag use')!.getAttribute('href'), '#person')
  assert.equal(draw(true), 'Czeka na mnie')
  assert.equal(chart.querySelector('use')!.getAttribute('href'), '#group')
  setLanguage('en')
  assert.equal(draw(true), 'Needs you')
  item.manual = false
  assert.equal(draw(true), undefined)
  assert.doesNotMatch(chart.title, /Check the preview/)
  assert.ok(!chart.querySelector('.humanFlag:not([hidden])'))
})

test('the same row can switch from a shared build to an exclusive manual window', ctx => {
  const { doc } = panelDOM(ctx)
  const card = doc.createElement('span')
  const chart = doc.createElement('button')
  const item = { ...job, class: 'build', window: false, exclusive: false }
  renderAccess(card, item)
  assert.equal(card.textContent, 'Współdzielone')
  Object.assign(item, { class: 'window', window: true, exclusive: true, manual: true })
  renderAccess(card, item)
  assert.match(card.textContent!, /Test ręczny.*na wyłączność/)
  setLanguage('en')
  renderAccess(chart, item, { label: '#14', running: true, state: sample() })
  assert.match(chart.title, /Manual test.*Exclusive machine access/)
  assert.equal(chart.querySelector('use')!.getAttribute('href'), '#lock')
})

test('the card and chart use the same reported mode even for a custom job category', ctx => {
  const { doc } = panelDOM(ctx)
  const card = doc.createElement('span')
  const link = doc.createElement('button')
  for (const [exclusive, label, icon] of [
    [true, 'Maszyna na wyłączność', '#lock'],
    [false, 'Współdzielone', '#group'],
    [null, 'Nieznany tryb dostępu', '#unknownAccess']
  ] as const) {
    const item = { ...job, class: 'custom', exclusive }
    renderAccess(card, item)
    renderAccess(link, item, { label: '#14 <custom>', running: false, state: sample() })
    assert.equal(card.textContent, label)
    assert.equal(link.textContent, '#14 <custom>')
    assert.equal(link.querySelector('custom'), null)
    assert.equal(link.title, '#14 · Batch 14 · ' + label + ' · Priorytet bazowy -3')
    for (const node of [card, link]) {
      assert.equal(node.querySelectorAll('svg').length, 1)
      assert.ok(!node.querySelector('.humanFlag:not([hidden])'))
      assert.equal(node.querySelector('use')!.getAttribute('href'), icon)
      assert.ok(doc.getElementById(icon.slice(1)))
    }
  }
  setLanguage('en')
  renderAccess(link, { ...job, exclusive: null }, { label: '#14', running: true, state: sample() })
  assert.equal(link.getAttribute('aria-label'), '#14 · Batch 14 · Unknown access mode · Base priority -3 · In progress')
})

test('light work and an explicit exclusive reason are described in one line', ctx => {
  const { doc } = panelDOM(ctx)
  const card = doc.createElement('span')
  const item = { ...job, light: true, overlapped: [3, '4', 'idle:tool:50', 0, -1, null] as unknown[] }
  renderAccess(card, item)
  assert.equal(card.textContent, 'Bez rezerwacji')
  assert.match(card.title, /najniższym priorytecie/)
  assert.equal(accessNote(item), 'Lekkie zadanie · bez rezerwacji · Działało obok pracy na wyłączność #3, #4')
  renderAccess(card, { ...item, light_converted: true })
  assert.equal(card.textContent, 'Współdzielone')
  setLanguage('en')
  assert.equal(accessNote({ ...item, light_converted: true, overlapped: 'bad' as unknown as unknown[] }),
    'Light work past its time limit · now counts as ordinary work')
  assert.equal(accessNote({ exclusive_reason: 'Profiles every core.', light_overlap: [7], light_declined: ' ' }),
    'Exclusive because: Profiles every core. · Light work ran beside it: #7')
  assert.equal(accessNote({ light_declined: '6 light jobs already run', exclusive_reason: 5 as unknown as string }),
    'Not light: 6 light jobs already run')
  assert.equal(accessNote({}), '')
  setLanguage('pl')
})

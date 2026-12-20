import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { timeline, duration, estimateCaption } from './timeline.ts'
import { panelDOM } from './dom.fixture.ts'
import { sample } from '../queue.fixture.ts'
import { setLanguage } from '../messages.ts'
setLanguage('pl')

test('a late start without an end cannot cover an earlier slot or steal another ticket’s edit', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const state = sample()
  state.status.mode = 'priority'
  const job = state.jobs.waiting[0]
  state.jobs.waiting = [
    { ...job, ticket: 21, priority: 4, estimated_start: 2100, estimated_end: 2210 },
    { ...job, ticket: 22, priority: 0, estimated_start: 3600, estimated_end: null },
    { ...job, ticket: 23, priority: 5, estimated_start: 2210, estimated_end: 2359 }
  ]
  const edited: number[] = []
  const render = timeline(doc, () => assert.fail('Unexpected ticket jump'), row => edited.push(row.ticket))
  const order = () => [...get('#waiting').children].map(node => node.getAttribute('data-key'))
  render(state)
  assert.deepEqual(order(), ['21', '23', '22'])
  const earlier = get('#waiting article:nth-child(2) .estimate')
  click('#waiting article:nth-child(2) .estimate')
  state.jobs.waiting[2].estimated_start = 2000
  render(state)
  assert.deepEqual(order(), ['23', '21', '22'])
  assert.equal(get('#waiting article:first-child .estimate'), earlier)
  click('#waiting article:first-child .estimate')
  assert.deepEqual(edited, [23, 23])
})

test('the duration stays centered while a lighter band spans both limits and the queue range comes from the host', ctx => {
  const { get, doc } = panelDOM(ctx)
  const state = sample()
  const draw = timeline(doc, () => {}, () => {})
  Object.assign(state.status, { mode: 'priority', forecast_seconds: 120, forecast_min_seconds: 84,
    forecast_max_seconds: 156, forecast_end: 1620 })
  state.jobs.running = []
  const job = state.jobs.waiting[0]
  Object.assign(job, { estimated_start: 1500, estimated_end: 1620, estimate_seconds: 120, uncertainty: '30%',
    uncertainty_seconds: 36, estimate_min_seconds: 84, estimate_max_seconds: 156 })
  draw(state)
  assert.equal(get('#waiting .projected').style.width, (120 / 156 * 100) + '%')
  assert.equal(get('#waiting .band').style.left, (84 / 156 * 100) + '%')
  assert.equal(get('#waiting .band').style.width, (72 / 156 * 100) + '%')
  assert.match(get('#waiting .estimate').textContent!, /~2:00.*±30%/)
  assert.match(get('#waiting .estimate').title, /1:24.*2:36/)
  assert.match(get('#waiting .track').title, /1:24.*2:36/)
  assert.match(get('#queueRange').textContent!, /1:24.*2:36/)
  assert.match(get('#horizon').textContent!, /Zasięg/)
  assert.match(get('#eta').textContent!, /2 min/)
  job.estimated_end = null
  draw(state)
  assert.ok(get('#waiting .track').hidden)
  assert.doesNotMatch(get('#queueRange').textContent!, /Cieniowanie/)
  Object.assign(job, { estimate_seconds: 0, uncertainty_seconds: null, uncertainty: null,
    estimate_min_seconds: null, estimate_max_seconds: null, estimated_end: null })
  state.status.forecast_max_seconds = null
  draw(state)
  assert.equal(get('#queueRange').textContent, '')
  assert.equal(get('#waiting .estimate').textContent, 'Podaj czas')
})

test('an active attempt in its margin stays green up to and including the last second', ctx => {
  const { doc, get } = panelDOM(ctx)
  const state = sample()
  const draw = timeline(doc, () => {}, () => {})
  Object.assign(state.status, { mode: 'priority', forecast_seconds: null, forecast_min_seconds: 0, forecast_max_seconds: 15 })
  const job = state.jobs.running[0]
  state.jobs.waiting = []
  Object.assign(job, { since: 1477, estimate_seconds: 8, uncertainty_seconds: 30, estimate_min_seconds: 0,
    estimate_max_seconds: 38, estimated_end: null, estimated_start: 1477 })
  draw(state)
  assert.ok(get('#running .over').hidden)
  assert.ok(!get('#running .band').hidden)
  assert.equal(get('#running .band').style.left, '0%')
  assert.match(get('#running .estimate').textContent!, /±30 s/)
  assert.doesNotMatch(get('#projection').textContent!, /przekrocz/i)
  state.status.sampled_at = 1515
  draw(state)
  assert.ok(get('#running .over').hidden)
  state.status.sampled_at++
  draw(state)
  assert.ok(!get('#running .over').hidden)
  assert.match(get('#projection').textContent!, /przekrocz/i)
})

test('one estimate column uses total minutes and two-digit seconds at every duration', ctx => {
  const { get, doc } = panelDOM(ctx)
  const state = sample()
  const draw = timeline(doc, () => {}, () => {})
  const job = state.jobs.running[0]
  for (const [seconds, text, units] of [[5, '~0:05', '5 s'], [60, '~1:00', '1 min'], [80, '~1:20', '1 min 20 s'],
    [3600, '~60:00', '1 godz.'], [4800, '~80:00', '1 godz. 20 min'], [7509, '~125:09', '2 godz. 5 min 9 s']] as const) {
    job.estimate_seconds = seconds
    draw(state)
    const value = get('#running .estimate')
    assert.equal(value.textContent, text)
    assert.ok(value.title.includes('Szacowany czas pracy · ~' + units))
    assert.equal(value.getAttribute('aria-label'), value.title)
    assert.equal(get('#waiting .estimate').textContent, 'Podaj czas')
  }
  setLanguage('en')
  try {
    draw(state)
    assert.match(get('#running .estimate').title, /Estimated runtime · ~2 h 5 min 9 s/)
  } finally { setLanguage('pl') }
})

test('the clock and duration pairs are centered on the axis ends with the cursor in a separate row', ctx => {
  const { get, doc } = panelDOM(ctx)
  const sheet = doc.createElement('style')
  sheet.textContent = readFileSync(new URL('./panel.css', import.meta.url), 'utf8')
  doc.head.append(sheet)
  const style = (selector: string) => doc.defaultView!.getComputedStyle(get(selector))
  assert.equal(style('#scale').display, 'grid')
  for (const [selector, edge, shift] of [['.begin', 'start', '-50%'], ['.finish', 'end', '50%']]) {
    const label = style('#scale ' + selector)
    assert.equal(label.justifySelf, edge)
    assert.equal(label.textAlign, 'center')
    assert.equal(label.transform, `translateX(${shift})`)
  }
  assert.equal(style('#cursorLabel').gridRow, '2')
})

test('the host supplies the exclusive total and the next shared start without inventing unknown durations', ctx => {
  const { get, doc } = panelDOM(ctx)
  const state = sample()
  const draw = timeline(doc, () => {}, () => {})
  Object.assign(state.status, { mode: 'priority', exclusive_seconds: 240, unknown_exclusive: 1, first_shared_start: 1580,
    long_exclusive: [{ dispatchId: 'ctx_0123456789ab', tickets: [13, 14] }] })
  draw(state)
  assert.match(get('#longBatch').textContent!, /#13.*#14/)
  assert.equal(get('#longBatch').closest('details')?.open, false)
  assert.equal(get('#longBatch').classList.contains('pending'), false)
  assert.match(get('#exclusiveSummary').textContent!, /4 min.*1 bez/)
  assert.match(get('#firstShared').textContent!, /2 min/)
  state.status.missing_estimates = [14]
  state.status.measurement_seconds = 180
  state.jobs.waiting[0].history_seconds = 50
  draw(state)
  assert.match(get('#projection').textContent!, /#14/)
  assert.match(get('#exclusiveSummary').textContent!, /3 min/)
  state.status.unknown_exclusive = 0
  state.status.first_shared_start = 1500
  state.status.long_exclusive = []
  draw(state)
  assert.equal(get('#longBatch').textContent, '')
  assert.match(get('#firstShared').textContent!, /teraz/)
  assert.ok(!get('#exclusiveSummary').textContent!.includes('bez'))
})

test('a shared start can precede the end of exclusive work and grouped tickets open their own cards', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const s = sample()
  const opened: number[] = []
  const draw = timeline(doc, ticket => opened.push(ticket), () => assert.fail('Unexpected ticket edit'))
  const [shared] = s.jobs.waiting
  shared.estimated_start = s.status.sampled_at + 1200
  s.jobs.waiting.push({ ...shared, ticket: 15, exclusive: true }, { ...shared, ticket: 16 })
  Object.assign(s.status, { first_shared_start: shared.estimated_start, exclusive_seconds: 6300,
    long_exclusive: [{ dispatchId: 'ctx_x', tickets: [13, 15, 99] }] })
  draw(s)
  assert.match(get('#firstShared').textContent!, /za ok\. 20 min/)
  assert.match(get('#exclusiveSummary').textContent!, /łącznie.*1 godz\. 45 min/)
  assert.doesNotMatch(get('#firstShared').textContent!, /~\+|15/)
  assert.equal(get('#nextTickets').children.length, 2)
  assert.equal(get('#longBatch').querySelectorAll('button').length, 2)
  assert.doesNotMatch(get('#longBatch').textContent!, /99/)
  click('#nextTickets button:last-child')
  const disclosure = get('#exclusiveInfo') as HTMLDetailsElement
  disclosure.open = true
  const link = get('#longBatch button:last-child')
  link.focus()
  draw(s)
  assert.equal(disclosure.open, true)
  assert.equal(doc.activeElement, link)
  click('#longBatch button:last-child')
  assert.deepEqual(opened, [16, 15])
  s.jobs.waiting = [shared]
  draw(s)
  assert.ok(get('#longBatch p').hidden)
  assert.equal(get('#nextTickets').childElementCount, 1)
  s.status.paused = true
  draw(s)
  assert.ok(get('#firstShared').hidden)
  assert.equal(get('#nextTickets').childElementCount, 0)
  s.status = sample().status
  draw(s)
  assert.ok(disclosure.hidden)
  assert.equal(get('#longBatch').childElementCount, 0)
  s.status.unknown_exclusive = 2
  draw(s)
  assert.equal(disclosure.hidden, false)
  assert.match(get('#exclusiveSummary').textContent!, /wyłączność.*2 bez/)
  assert.doesNotMatch(get('#exclusiveSummary').textContent!, /0 min|0 s|undefined/)
})

test('rounds displayed projections and distinguishes seconds, minutes and hours', () => {
  assert.equal(duration(6), '6 s')
  assert.equal(duration(120), '2 min')
  assert.equal(duration(3720), '1 godz. 2 min')
  assert.equal(duration(3600), '1 godz.')
  assert.equal(duration(3601), '1 godz. 1 min')
  assert.equal(duration(3601, 'second'), '1 godz. 1 s')
  assert.equal(estimateCaption(4805), 'Szacowany czas pracy · ~1 godz. 20 min 5 s')
  assert.equal(estimateCaption(null), 'Podaj czas')
})

test('elapsed time remains visible without an ETA and rows are keyed when estimates arrive', t => {
  const { get, click, doc } = panelDOM(t)
  const state = sample()
  const run = state.jobs.running[0]
  const wait = state.jobs.waiting[0]
  const edit: number[] = []
  const jump: number[] = []
  const draw = timeline(doc, ticket => jump.push(ticket), job => edit.push(job.ticket))
  draw(state)
  const first = get('#running article')
  assert.equal(get('#timeline').hidden, false)
  assert.equal(get('#timeHeading').textContent, 'Oś czasu')
  assert.equal(get('#eta').textContent, 'Czas do teraz')
  assert.ok(!get('#scale').hidden)
  assert.match(get('#startLabel').textContent!, /^Od \d\d:\d\d$/)
  assert.equal(get('#elapsedSpan').textContent, '16:40 temu')
  assert.equal(get('#cursorLabel').textContent, 'Teraz')
  assert.equal(get('#timeline').dataset.now, 'end')
  assert.ok(get('#timeline').classList.contains('observed'))
  assert.ok(!get('#bars .track').hidden)
  assert.match(get('#bars .actual').textContent!, /Działa od 16:40/)
  assert.match(get('#bars>div:last-child .elapsed').textContent!, /Czeka od 16:40/)
  assert.equal(get('#bars .estimate').textContent, 'Podaj czas')
  assert.match(get('#projection').textContent!, /prognozę/)
  click('#bars button')
  click('#bars .estimate')
  assert.deepEqual(jump, [13])
  assert.deepEqual(edit, [13])
  run.progress = { done: 1, total: 2 }
  wait.history_seconds = 200
  draw(state)
  assert.ok(first === get('#running article'))
  assert.ok(!get('#timeline').classList.contains('observed'))
  assert.match(get('#eta').textContent!, /20 min/)
  assert.match(get('#bars .estimate').title, /postępu/)
  assert.equal(get('#bars .track').hidden, false)
  assert.equal(get('#bars .elapsed').hidden, true)
  assert.equal(get('#scale').hidden, false)
  assert.equal(get('#bars .projected').style.left, (1000 / 2200 * 100) + '%')
  assert.equal(get('#timeline').dataset.now, 'between')
  assert.equal(get('#cursorLabel').textContent, 'Teraz')
  assert.match(get('#horizon').textContent!, /^Koniec ~\d\d:\d\d$/)
  assert.match(get('#futureSpan').textContent!, /20 min/)
  assert.equal(get('#bars>div:last-child .projected').style.left, (2000 / 2200 * 100) + '%')
  run.estimate_seconds = 30
  draw(state)
  assert.match(get('#projection').textContent!, /przekrocz/i)
  assert.ok(!get('#scale').hidden)
  assert.ok(!get('#bars .track').hidden)
  assert.ok(!get('#bars .over').hidden)
  assert.equal(get('#bars>div:last-child .track').hidden, false)
  assert.match(get('#startLabel').textContent!, /^Start \d\d:\d\d$/)
  assert.equal(get('#horizon').textContent!, 'Po blokadzie')
  assert.match(get('#futureSpan').textContent!, /4 min/)
  assert.equal(get('#timeline').dataset.now, 'between')
  assert.match(get('#conditional').textContent!, /#13/)
  assert.match(get('#eta').textContent!, /4 min po #13/)
  assert.match(get('#bars>div:last-child .track').title, /Po #13/)
  delete run.estimate_seconds
  delete run.progress
  draw(state)
  assert.ok(!get('#bars .track').hidden)
  assert.ok(!get('#bars .spent').hidden)
  assert.ok(get('#bars .projected').hidden)
  assert.match(get('#bars .actual').textContent!, /16:40/)
  state.status.paused = true
  draw(state)
  assert.match(get('#projection').textContent!, /wstrzymana/i)
  state.jobs = { waiting: [], running: [] }
  draw(state)
  assert.ok(get('#timeline').hidden)
})

test('a ticket keeps its access icon and focus when estimates arrive or the mode changes', ctx => {
  const { doc, get } = panelDOM(ctx)
  const state = sample()
  const draw = timeline(doc, () => assert.fail(), () => assert.fail())
  draw(state)
  const link = get('#bars .ticket')
  const icon = get('#bars .ticket use')
  link.focus()
  assert.equal(icon.getAttribute('href'), '#group')
  assert.match(link.title, /#13 · Run 13 · Współdzielone/)
  state.jobs.running[0].exclusive = true
  state.jobs.running[0].estimate_seconds = 1900
  draw(state)
  assert.equal(doc.activeElement, link)
  assert.equal(get('#bars .ticket use'), icon)
  assert.equal(icon.getAttribute('href'), '#lock')
  assert.equal(link.textContent, '#13')
  assert.match(link.getAttribute('aria-label')!, /#13 · Run 13 · Maszyna na wyłączność/)
})

test('the cursor remains visible when an active job runs beyond its estimate and the end is unknown', ctx => {
  const { doc, get } = panelDOM(ctx)
  const s = sample()
  const run = s.jobs.running[0]
  Object.assign(run, { estimate_seconds: 760, since: 683, initial_seconds: 700 })
  s.jobs.waiting[0].since = 1480
  const draw = timeline(doc, () => assert.fail(), () => assert.fail())
  draw(s)
  assert.equal(get('#cursorLabel').textContent, 'Teraz')
  assert.equal(get('#timeline').dataset.now, 'end')
  assert.match(get('#bars .actual').textContent!, /13:37.*12:40.*\+0:57/)
  assert.match(get('#bars .actual').textContent!, /Start \d{1,2}:\d{2}/)
  assert.ok(get('#bars .active').classList.contains('live'))
  assert.match(get('#bars .actual').title, /11:40/)
  assert.equal(get('#bars .over').style.width, (57 / 817 * 100) + '%')
  assert.equal(get('#bars .projected').hidden, true)
  s.status.sampled_at++
  draw(s)
  assert.match(get('#bars .actual').textContent!, /\+0:58/)
  assert.equal(get('#bars .over').style.width, (58 / 818 * 100) + '%')
  run.estimate_seconds = 1200
  draw(s)
  assert.ok(get('#bars .over').hidden)
  assert.ok(!get('#bars .projected').hidden)
  assert.doesNotMatch(get('#bars .actual').textContent!, /\+0:58/)
  draw(s, true)
  assert.ok(!get('#bars .active').classList.contains('live'))
  assert.equal(get('#cursorLabel').textContent, 'Ostatni odczyt')
  s.jobs.running = []
  Object.assign(s.jobs.waiting[0], { estimate_seconds: 80, waits_for: [], why: '' })
  draw(s)
  assert.equal(get('#timeline').dataset.now, 'start')
  assert.equal(get('#cursorLabel').textContent, 'Teraz')
})

test('a partial host forecast keeps run times distinct from start times, then restores bars in place', ctx => {
  const { doc, get } = panelDOM(ctx)
  const state = sample()
  const later = state.jobs.waiting[0]
  Object.assign(state.status, { mode: 'priority', forecast_seconds: null, free_ram_gb: 29,
    ram_floor_gb: 8, missing_estimates: [15] })
  Object.assign(state.jobs.running[0], { estimate_seconds: 1100, estimated_start: 500, estimated_end: 1600 })
  Object.assign(later, { estimate_seconds: 258, estimated_start: null, estimated_end: null, mem_gb: 24 })
  state.jobs.waiting.push({ ...later, ticket: 15, estimate_seconds: null })
  const draw = timeline(doc, () => {}, () => {})
  draw(state)
  const card = get('#waiting .interval')
  assert.equal(get('#eta').textContent, 'Częściowa prognoza')
  assert.match(get('#scheduleGap').textContent!, /bez prognozy startu.*1.*po prawej/i)
  assert.match(get('#scheduleGap').textContent!, /#14.*24 GB.*29 GB.*8 GB/)
  assert.match(get('#projection').textContent!, /Brak estymaty.*#15/)
  assert.ok(get('#waiting .interval .track').hidden)
  assert.equal(get('#waiting .interval .estimate').textContent, '~4:18')
  assert.match(get('#waiting .interval .elapsed').textContent!, /Czeka od/)
  setLanguage('en')
  try {
    state.jobs.waiting.pop()
    state.status.missing_estimates = []
    state.status.free_ram_gb = null
    draw(state)
    assert.match(get('#scheduleGap').textContent!, /without a start time.*1.*right/i)
    assert.doesNotMatch(get('#scheduleGap').textContent!, /GB/)
    assert.equal(get('#projection').textContent, '')
    state.status.paused = true
    draw(state)
    assert.equal(get('#scheduleGap').hidden, true)
    state.status.paused = false
    Object.assign(later, { estimated_start: 1600, estimated_end: 1858 })
    Object.assign(state.status, { free_ram_gb: 32, forecast_seconds: 358, forecast_end: 1858 })
    draw(state)
    assert.equal(get('#scheduleGap').hidden, true)
    assert.equal(get('#scheduleGap').textContent, '')
    assert.equal(get('#waiting .interval'), card)
    assert.equal(get('#waiting .interval .track').hidden, false)
    assert.equal(get('#waiting .interval .estimate').textContent, '~4:18')
  } finally { setLanguage('pl') }
})

test('a cycle with known durations has no finish time or projected bars', ctx => {
  const { doc, get } = panelDOM(ctx)
  const state = sample()
  state.graph.cycles = [[13, 14, 13]]
  state.jobs.running[0].estimate_seconds = 1900
  state.jobs.waiting[0].estimate_seconds = 600
  timeline(doc, () => assert.fail(), () => assert.fail())(state)
  assert.ok(!get('#scale').hidden)
  assert.ok(get('#timeline').classList.contains('observed'))
  assert.ok(!get('#bars .track').hidden)
  assert.match(get('#projection').textContent!, /blokady/)
})

test('elapsed bars share one past axis and a cached snapshot ends at its observation', ctx => {
  const { get, doc } = panelDOM(ctx)
  const state = sample()
  const draw = timeline(doc, () => assert.fail(), () => assert.fail())
  const run = state.jobs.running[0]
  const wait = state.jobs.waiting[0]
  run.since = 1250
  draw(state)
  const width = (kind: string) => kind === 'active' ? get('#bars .spent').style.width
    : get('#waiting .interval .elapsed').style.getPropertyValue('--extent')
  assert.equal(width('active'), '25%')
  assert.equal(width('pending'), '100%')
  assert.match(get('#bars .actual').textContent!, /Działa od 4:10/)
  draw(state, true)
  assert.equal(get('#cursorLabel').textContent, 'Ostatni odczyt')
  assert.equal(get('#timeline').dataset.now, '')
  assert.equal(width('active'), '25%')
  run.since = wait.since = state.status.sampled_at
  draw(state)
  assert.equal(width('pending'), '0%')
  assert.equal(get('#elapsedSpan').textContent, '')
  assert.equal(get('#cursorLabel').textContent, 'Teraz')
  state.status.sampled_at += 1
  draw(state)
  assert.equal(width('active'), '100%')
  assert.equal(get('#elapsedSpan').textContent, '0:01 temu')
})

test('a late nested run never removes the parent bar, duplicates its clock or counts its estimate twice', ctx => {
  const { get, doc } = panelDOM(ctx)
  const state = sample()
  setLanguage('en')
  const start = new Date(2026, 11, 19, 13, 47, 21).getTime() / 1000
  state.status.sampled_at = start + 445
  const parent = state.jobs.running[0]
  Object.assign(parent, { ticket: 3389, since: start, estimate_seconds: 760, waits_for: [3405] })
  state.jobs.running.push({ ...parent, ticket: 3405, parent: 3389, since: start + 217, waits_for: [],
    estimate_seconds: null, history_seconds: 56 })
  Object.assign(state.jobs.waiting[0], { since: start - 2646, ticket: 3385, waits_for: [3389], estimate_seconds: 180 })
  const draw = timeline(doc, () => {}, () => {})
  draw(state)
  assert.equal(get('#bars .estimate').textContent, '~12:40')
  assert.equal(get('#waiting .interval .estimate').textContent, '~3:00')
  assert.equal(get('#timeline').dataset.now, 'between')
  assert.match(get('#conditional').textContent!, /#3389/)
  assert.doesNotMatch(get('#conditional').textContent!, /#3405/)
  assert.equal(get('#bars .active .spent').style.left, '0%')
  assert.match(get('#bars .active .actual').textContent!, /7:25.*12:40/)
  assert.match(get('#bars .live .actual').textContent!, /3:48.*0:56.*2:52/)
  assert.equal(doc.querySelectorAll('#bars .active .elapsed:not([hidden])').length, 0)
  assert.equal(doc.querySelectorAll('#bars .active .track:not([hidden])').length, 2)
  assert.equal(doc.querySelectorAll('#bars .active .over:not([hidden])').length, 1)
  state.status.mode = 'shortest'
  draw(state)
  assert.equal(get('#timeline').dataset.now, 'end')
  assert.equal(get('#timeline').style.getPropertyValue('--now-ratio'), '1')
  assert.equal(get('#cursorLabel').textContent, 'Now')
  assert.equal(get('#horizon').textContent, '')
  assert.equal(doc.querySelectorAll('#bars .active .track:not([hidden])').length, 2)
  assert.equal(get('#waiting .interval .projected').parentElement!.hidden, true)
})

test('a short elapsed interval and a long future have distinct endpoints on the same axis', ctx => {
  const { get, doc } = panelDOM(ctx)
  const state = sample()
  setLanguage('en')
  const start = new Date(2026, 11, 19, 13, 32).getTime() / 1000
  state.status.sampled_at = start + 421
  Object.assign(state.jobs.running[0], { since: start, estimate_seconds: 432 })
  state.jobs.waiting[0].estimate_seconds = 5689
  const draw = timeline(doc, () => {}, () => {})
  draw(state)
  assert.equal(get('#startLabel').textContent, 'Start 13:32')
  assert.equal(get('#elapsedSpan').textContent, '7:01 ago')
  assert.equal(get('#cursorLabel').textContent, 'Now')
  assert.equal(get('#horizon').textContent, 'End ~15:14')
  assert.equal(get('#futureSpan').textContent, '+1 h 35 min')
  delete state.jobs.waiting[0].estimate_seconds
  draw(state)
  assert.equal(get('#horizon').textContent, 'Known span')
  assert.equal(get('#futureSpan').textContent, '+11 s')
})

test('compact timeline rows show the ticket and keep the short name in the accessible label', ctx => {
  const { doc, get } = panelDOM(ctx)
  const state = sample()
  const draw = timeline(doc, () => {}, () => {})
  const job = state.jobs.running[0]
  job.display_name = 'Restore photos'
  job.description = 'Check all original files'
  job.priority = 5
  draw(state)
  const ticket = get('#bars .active .ticket')
  assert.equal(ticket.textContent, '#13')
  assert.equal(ticket.dataset.priority, '+5')
  assert.ok(ticket.title.includes('5'))
  assert.ok(get('#bars .active .track').title.includes(ticket.title))
  assert.equal(get('#waiting .elapsed').title, get('#waiting .ticket').title)
  assert.match(ticket.getAttribute('aria-label')!, /Restore photos/)
  assert.doesNotMatch(ticket.title, /Check all original files/)
  assert.doesNotMatch(get('#bars .interval').textContent!, /Restore photos|Check all original files/)
  delete job.description
  job.display_name = 'Restore photos — Inspect the backups'
  draw(state)
  assert.match(ticket.title, /Restore photos/)
  assert.doesNotMatch(ticket.title, /Inspect the backups/)
  assert.doesNotMatch(get('#bars .active .estimate').title, /Inspect the backups/)
  assert.ok(get('#waiting .interval .ticket').title.includes(state.jobs.waiting[0].label))
})

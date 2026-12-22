import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { panelDOM } from './dom.fixture.ts'
import { machineView } from './view.ts'
import { machine, worker } from '../queue.fixture.ts'

const unexpectedEdit = () => assert.fail('Unexpected edit')

test('one live row expands inline from the ticket or bar and keeps graph selection and actions in sync', ctx => {
  const { doc, get, click } = panelDOM(ctx)
  const host = machine()
  const state = host.snapshot!
  const first = state.jobs.waiting[0]
  first.since = 250
  first.display_name = 'Confirm totals'
  first.description = 'Check all values.'
  first.project_id = 'reports'
  const actions: string[] = []
  const draw = machineView(doc, (_, j) => actions.push('priority ' + j.ticket), (_, j) => actions.push('time ' + j.ticket))
  draw.tick()
  assert.equal(doc.querySelectorAll('#timeline article').length, 0)
  draw(host)
  assert.equal(doc.querySelectorAll('#overview article[data-key="14"]').length, 1)
  const row = get('#timeline #waiting article')
  const button = get('#waiting .ticket')
  const card = get('#waiting .jobBody')
  assert.ok(doc.getElementById(button.getAttribute('aria-controls')!) === card)
  assert.ok(card.hidden)
  assert.ok(!get('#waiting .jobWarning').hidden)
  assert.ok(!get('#waiting .jobWarning').closest('.jobBody'))
  click('#waiting .ticket')
  assert.ok(!card.hidden)
  assert.equal(get('#waiting .label').textContent, first.display_name)
  assert.equal(get('#waiting .jobDescription').textContent, first.description)
  assert.equal(get('#waiting .projectName').textContent, 'Projekt · reports')
  assert.equal(get('#graph button:last-child').getAttribute('aria-pressed'), 'true')
  click('#waiting .priority')
  click('#waiting .editEstimate')
  assert.deepEqual(actions, ['priority 14', 'time 14'])
  state.status.sampled_at++
  draw(host)
  draw.tick()
  assert.ok(row === get('#waiting article'))
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  click('#waiting .ticket')
  assert.ok(card.hidden)
  click('#waiting .elapsed')
  assert.ok(!card.hidden)
  click('#running .track')
  assert.ok(card.hidden)
  assert.ok(!get('#running .jobBody').hidden)
  assert.equal(doc.querySelectorAll('#overview .jobBody:not([hidden])').length, 1)
  state.jobs.running = []
  state.jobs.waiting = []
  state.graph.edges = []
  state.problems = []
  draw(host)
  draw.jump(first.ticket)
  assert.equal(doc.querySelectorAll('#bars article').length, 0)
  assert.ok(get('#timeline').hidden)
  assert.ok(!get('#emptyQueue').hidden)
})

test('the unified timeline follows projected order and preserves the actual blockers in each card', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const host = machine()
  const s = host.snapshot!
  s.jobs.waiting.push({ ...s.jobs.waiting[0], ticket: 15, pid: 321 })
  s.projected = [[15], [14]]
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  draw(host)
  assert.equal(get('#waiting article').dataset.key, '15')
  click('#waiting article:last-child .ticket')
  assert.match(get('#waiting article:last-child .reason').textContent!, /#13/)
  get('#timeline').removeAttribute('open')
  draw.jump(15)
  assert.ok(get('#timeline').hasAttribute('open'))
  assert.ok(!get('#waiting article .jobBody').hidden)
  assert.ok(get('#waiting article:last-child .jobBody').hidden)
})

test('a ticket uses the provider upper limit for red alerts and the center for the difference', ctx => {
  const { doc, get } = panelDOM(ctx)
  const m = machine()
  const render = machineView(doc, unexpectedEdit, unexpectedEdit)
  const state = m.snapshot!
  const job = state.jobs.running[0]
  Object.assign(job, { since: 1462, estimate_seconds: 8, uncertainty_seconds: 30, estimate_min_seconds: 0, estimate_max_seconds: 38 })
  render(m)
  assert.ok(get('#running .runtimeAlert').hidden)
  assert.equal(get('#running .deltaTime').textContent, '+0:30')
  assert.ok(!get('#running .deltaTime').classList.contains('late'))
  assert.match(get('#running .timeSource').textContent!, /0:00.*0:38/)
  state.status.sampled_at++
  render(m)
  assert.ok(!get('#running .runtimeAlert').hidden)
  assert.match(get('#running .runtimeAlert').textContent!, /0:01/)
  assert.ok(get('#running .deltaTime').classList.contains('late'))
})

test('each running card shows a missing declared time or the live overrun for its current attempt', ctx => {
  const { doc, get } = panelDOM(ctx)
  let now = 0
  const render = machineView(doc, unexpectedEdit, unexpectedEdit, undefined, () => now)
  const m = machine()
  const running = m.snapshot!.jobs.running[0]
  Object.assign(running, { timing_alert: 'unestimated', history_seconds: 80 })
  render(m)
  const flag = get('#running .runtimeAlert')
  assert.ok(!flag.hidden && flag.classList.contains('pending'))
  assert.match(flag.textContent!, /Brak/)
  assert.ok(get('#waiting .runtimeAlert').hidden)
  assert.ok(get('#running .jobDetails').hidden)
  delete running.timing_alert
  Object.assign(running, { attempt_since: 1490, attempt: 2, estimate_seconds: 11 })
  render(m)
  assert.ok(flag.hidden)
  now = 1000
  render.tick()
  assert.ok(!flag.hidden && flag.classList.contains('late'))
  assert.match(flag.textContent!, /0:00/)
  now = 66000
  render.tick()
  assert.match(flag.textContent!, /1:05/)
  assert.equal(get('#running .deltaTime').textContent, '+1:05')
  Object.assign(running, { timing_alert: 'overdue', overdue_seconds: 65 })
  m.snapshot!.status.sampled_at += 66
  m.error = 'offline'
  render(m)
  now += 1_000_000
  render.tick()
  assert.match(flag.textContent!, /1:05/)
  delete m.error
  delete running.timing_alert
  delete running.overdue_seconds
  running.estimate_seconds = 300
  render(m)
  assert.ok(flag.hidden)
  running.retry_state = 'waiting'
  running.estimate_seconds = null
  render(m)
  assert.ok(flag.hidden)
  running.retry_state = null
  for (const state of ['granted', 'fencing'] as const) {
    running.state = state
    render(m)
    assert.ok(flag.hidden)
    assert.ok(get('#running .comparison').hidden)
  }
  running.state = 'running'
  render(m)
  assert.ok(!flag.hidden)
  running.alive = false
  render(m)
  assert.ok(get('#missing .runtimeAlert').hidden)
})

test('a ticketed question refreshes all markers even if jobs have not changed', ctx => {
  const { doc, get } = panelDOM(ctx)
  const render = machineView(doc, unexpectedEdit, unexpectedEdit)
  const m = machine()
  const s = m.snapshot!
  const pending = s.jobs.waiting[0]
  const selectors = ['#waiting', '#graph button:last-child', '#bars [data-key="14"]']
  render(m)
  const question = { id: 'a', ticket: pending.ticket, requester: 'QA', question: '<img> Approve?', impact: 'Export blocked' }
  s.reviews = [question]
  render(m)
  for (const root of selectors) {
    const marker = get(root + ' .humanFlag')
    assert.ok(!marker.hidden)
    assert.match(marker.title, /Czeka na mnie.*<img> Approve/)
  }
  assert.ok(!doc.querySelector('img'))
  assert.match(get('#waiting .humanImpact').textContent!, /Export blocked/)
  question.question = 'Again?'
  render(m)
  assert.match(get('#waiting .humanFlag').title, /Again/)
  s.reviews = []
  render(m)
  assert.ok(!doc.querySelector('.humanFlag:not([hidden])'))
  assert.equal(get('#waiting .humanImpact').textContent, '')
})

test('a human hold appears on the running card and clears when the operation changes', ctx => {
  const { doc, get } = panelDOM(ctx)
  const render = machineView(doc, unexpectedEdit, unexpectedEdit)
  const m = machine()
  const active = m.snapshot!.jobs.running[0]
  active.window = true
  active.manual = false
  render(m)
  assert.ok(get('#running .humanFlag').hidden)
  assert.ok(get('#running .manualTools').hidden)
  active.manual = true
  active.exclusive = true
  render(m)
  assert.ok(!get('#running .humanFlag').hidden)
  assert.ok(get('#waiting .humanFlag').hidden)
  assert.match(get('#running .humanImpact').textContent!, /Test ręczny/)
  assert.equal(get('#running .compactMode use').getAttribute('href'), '#lock')
  assert.equal(get('#running .humanFlag use').getAttribute('href'), '#person')
  active.manual = false
  render(m)
  assert.ok(get('#running .humanFlag').hidden)
  assert.equal(get('#running .humanImpact').textContent, '')
})

test('renders priorities, resources, dependencies, progress and two-way links as text', t => {
  const { doc, get, click } = panelDOM(t)
  const edits: number[] = []
  const draw = machineView(doc, (_, j) => edits.push(j.ticket), unexpectedEdit)
  const row = machine()
  row.waitWarning = { enabled: true, minutes: 10 }
  const s = row.snapshot!
  s.jobs.running[0].progress = { done: 3, total: 4, stage: 'Test <img>' }
  s.jobs.running[0].label = '<b>Run</b>'
  draw(row)
  assert.equal(get('#running .label').textContent, '<b>Run</b>')
  assert.equal(doc.querySelectorAll('article b, article img').length, 0)
  assert.match(get('#running .progress').textContent!, /75%/)
  assert.match(get('#running .progress').textContent!, /Test <img>/)
  assert.equal(get('#running progress').getAttribute('value'), '3')
  assert.ok(get('#waiting .progress').hidden)
  assert.match(get('#waiting .resources').textContent!, /CPU × 4/)
  assert.match(get('#waiting .reason').textContent!, /#13/)
  assert.equal(get('#running .duration use').getAttribute('href'), '#stopwatch')
  assert.equal(get('#waiting .duration use').getAttribute('href'), '#hourglass')
  assert.match(get('#running time').title, /^Działa od /)
  assert.match(get('#waiting time').title, /^Czeka od /)
  assert.equal(get('#waiting time').getAttribute('aria-label'), get('#waiting time').title)
  assert.match(get('#workers code').textContent!, /ctx_a/)
  click('#graph button:nth-child(2)')
  assert.ok(!get('#waiting .jobDetails').hidden)
  click('#links .jump')
  assert.equal(doc.activeElement, get('#waiting article'))
  click('#waiting .number')
  assert.equal(doc.activeElement, get('#graph button:nth-child(2)'))
  click('#waiting .owner button')
  assert.equal(doc.activeElement, get('#workers>div'))
  click('#workers .backlink')
  assert.equal(doc.activeElement, get('#waiting article'))
  assert.match(get('#waiting .jobWarning').title, /ponad 10 min/)
  assert.ok(get('#running .jobWarning').hidden)
  click('#running .priority')
  click('#waiting .priority')
  assert.deepEqual(edits, [14])
  row.workers.push({ ...worker, dispatchId: 'other' })
  draw(row)
  assert.match(get('#waiting .owner').textContent!, /Wspólna/)
  row.workers = []
  draw(row)
  assert.match(get('#workersError').textContent!, /Brak/)
  assert.match(get('#waiting .owner').textContent!, /sand/)
})

test('a remote submitter offers a workspace lookup without claiming it can switch directly', t => {
  const { get, doc, click } = panelDOM(t)
  const opened: string[] = []
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit, request => opened.push(request.workspace))
  const peer = machine()
  peer.snapshot!.jobs.waiting[0].dispatchId = worker.dispatchId
  peer.spaces = [{ id: 'key', path: worker.path, name: 'Rain timing', hostId: 'runtime:peer', badge: 'lab PC' }]
  draw(peer)
  const label = get('#waiting .label')
  assert.ok(!label.classList.contains('linked'))
  click('#waiting .label')
  assert.equal(get('#waiting .jobDetails').hidden, false)
  const manual = get('#waiting .owner button')
  assert.match(manual.title, /Rain timing.*lab PC/)
  assert.match(manual.textContent!, /Zgłosił.*Rain timing.*tester/)
  assert.doesNotMatch(manual.textContent!, /↗/)
  click('#waiting .owner button')
  click('#workers button')
  assert.deepEqual(opened, ['key', 'key'])
  assert.equal(get('#waiting .jobDetails').hidden, false)
  assert.equal(get('#navigation').textContent, '')
})

test('a waiting job can report a live worker before the provider knows its folder', t => {
  const { get, doc } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const peer = machine()
  peer.worktrees = {}
  peer.workers[0] = { ...worker, workspaceName: 'Rain measurement' }
  peer.workers.push({ ...worker, dispatchId: 'other' })
  peer.snapshot!.jobs.waiting[0].dispatchId = worker.dispatchId
  draw(peer)
  assert.match(get('#waiting .owner').textContent!, /Rain measurement/)
  assert.match(get('#waiting .owner').textContent!, /Zgłosił/)
  assert.match(get('#workers .backlink').textContent!, /#14/)
  assert.equal(doc.querySelectorAll('#workers .backlink').length, 1)
  peer.workers.shift()
  draw(peer)
  assert.match(get('#waiting .owner').textContent!, /ctx_a/)
  assert.equal(doc.querySelectorAll('#workers .backlink').length, 0)
})

test('a missing process is separate from active jobs, resources carry a reservation label', t => {
  const { get, doc } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const host = machine()
  host.snapshot!.jobs.running[0].alive = false
  host.snapshot!.problems = [{ type: 'dead_pid', tickets: [13], pid: 441 }]
  draw(host)
  assert.equal(get('#runningCount').textContent, '0')
  assert.equal(get('#missingCount').textContent, '1')
  assert.ok(get('#missing .duration').hidden)
  assert.equal(doc.querySelector('#bars [data-key="13"]'), null)
  assert.match(get('#missing .reason').textContent!, /Nie wykryto/)
  assert.match(get('#missing .resources').textContent!, /Rezerwacja/)
  assert.ok(get('#missing .accessNote').hidden)
  Object.assign(host.snapshot!.jobs.running[0], { exclusive: true, exclusive_reason: 'Profiles every core.' })
  draw(host)
  assert.equal(get('#missing .accessNote').textContent, 'Na wyłączność, bo: Profiles every core.')
  assert.ok(!get('#missing .accessNote').hidden)
  assert.match(get('#memory').textContent!, /GB wolne/)
  assert.match(get('#memory').parentElement!.title, /odczycie/)
  assert.match(get('#problems').textContent!, /441/)
  assert.notEqual(get('#missing article time').textContent, '16:40')
})

test('interpolation never polls the queue and measurement labels are distinct from reservations', t => {
  const { get, doc } = panelDOM(t)
  let now = 0
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit, undefined, () => now)
  const m = machine()
  m.snapshot!.status.cpu = { logical: 28, usage: 51.8 }
  m.snapshot!.jobs.running[0].cpu_percent = 11.6
  draw(m)
  assert.match(get('#cpuUsage').textContent!, /51,8%/)
  assert.match(get('#cpuUsage').parentElement!.title, /28/)
  assert.match(get('#running .usage').textContent!, /11,6%/)
  assert.ok(get('#waiting .usage').hidden)
  now += 1000
  draw.tick()
  assert.equal(get('#running time').textContent, '16:41')
  draw({ ...m, error: '503' })
  now += 1000
  draw.tick()
  assert.equal(get('#running time').textContent, '16:40')
  m.snapshot!.status.cpu = { logical: 28 }
  draw(m)
  assert.equal(get('#cpuUsage').textContent, 'Brak pomiaru')
  assert.match(get('#cpuUsage').parentElement!.title, /28 wątków/)
  assert.match(get('#cpuUsage').parentElement!.title, /pomiaru/)
  delete m.snapshot!.status.cpu
  m.snapshot!.status.free_ram_gb = null
  draw(m)
  assert.equal(get('#cpuUsage').textContent, 'Brak danych')
  assert.equal(get('#memory').textContent, 'Brak danych')
})

test('access icons follow tickets across forecast reordering, blockers and missing data', t => {
  const { doc, get, click } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const m = machine()
  const state = m.snapshot!
  state.jobs.waiting.push({ ...state.jobs.waiting[0], ticket: 15, exclusive: true })
  state.projected = [[15], [14]]
  draw(m)
  const icon = (selector: string) => get(selector + ' use').getAttribute('href')
  const second = '#graph button:nth-child(2)'
  assert.equal(icon(second), '#lock')
  assert.match(get(second).title, /#15 .*Maszyna na wyłączność/)
  assert.match(get(second).getAttribute('aria-label')!, /wyłączność.*Czekają na start/)
  assert.equal(get(second + ' svg').getAttribute('aria-hidden'), 'true')
  assert.equal(icon('#graph button'), '#group')
  click('#actual')
  assert.equal(icon(second), '#group')
  assert.match(get(second).title, /#14 .*Współdzielone/)
  state.jobs.waiting[0].exclusive = null
  draw(m)
  for (const selector of [second, '#bars [data-key="14"] .ticket', '#waiting [data-key="14"] .mode']) {
    assert.equal(icon(selector), '#unknownAccess')
    assert.match(get(selector).title, /Nieznany tryb dostępu/)
  }
})

test('shows forecast groups by default and lets the user inspect actual current blockers', t => {
  const { doc, get, click } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const m = machine()
  const state = m.snapshot!
  state.jobs.waiting.push({ ...state.jobs.waiting[0], ticket: 15 })
  state.graph.edges.push({ ...state.graph.edges[0], from: 15 })
  state.projected = [[15], [14]]
  draw(m)
  assert.equal(get('#future').getAttribute('aria-pressed'), 'true')
  assert.equal(get('#graph button:nth-child(2)').dataset.ticket, '15')
  assert.match(get('#graph button:nth-child(2)').textContent!, /1\. +#15/)
  click('#graph button:nth-child(3)')
  assert.match(get('#links').textContent!, /#15/)
  const selected = '#waiting article[data-key="14"]'
  assert.ok(!get(selected + ' .jobDetails').hidden)
  assert.ok(doc.activeElement !== get(selected))
  click('#links .jump')
  assert.ok(doc.activeElement === get(selected))
  click('#actual')
  assert.equal(get('#actual').getAttribute('aria-pressed'), 'true')
  assert.equal(get('#graph button:nth-child(2)').dataset.ticket, '14')
  assert.match(get('#links').textContent!, /#13/)
  state.problems = []
  draw(m)
  assert.equal(get('#actual').getAttribute('aria-pressed'), 'true')
  click('#future')
  assert.equal(get('#future').getAttribute('aria-pressed'), 'true')
  state.graph.cycles = [[13, 14, 13]]
  draw(m)
  assert.ok(get('#graphTabs').hidden)
  assert.ok(get('#graph button').classList.contains('cycle'))
})

test('only affected cards display long wait warnings and real errors still jump to the right job', t => {
  const { get, doc, click } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const m = machine()
  m.waitWarning = { enabled: true, minutes: 10 }
  m.snapshot!.jobs.waiting.push({ ...m.snapshot!.jobs.waiting[0], ticket: 15 })
  m.snapshot!.problems.push({ type: 'long_wait', tickets: [15] })
  draw(m)
  assert.equal(get('#problems').childElementCount, 0)
  assert.equal(doc.querySelectorAll('#waiting .jobWarning:not([hidden])').length, 2)
  assert.match(get('#waiting article:last-child .jobWarning').getAttribute('aria-label')!, /#15.*10 min/)
  m.snapshot!.problems = [{ type: 'cycle', tickets: [15, 13, 15] }]
  m.waitWarning.enabled = false
  draw(m)
  assert.equal(get('#problems').childElementCount, 1)
  assert.ok(get('#waiting .jobWarning').hidden)
  assert.ok(!get('#waiting article:last-child .jobError').hidden)
  assert.equal(get('#waiting article:last-child .jobWarning').title, '')
  click('#problems button:last-child')
  assert.equal(doc.activeElement, get('#waiting article:last-child'))
})

test('tickets keep distinct unlisted base values until the user names them', t => {
  const { doc, get } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const row = machine()
  row.snapshot!.jobs.running[0].priority = 8
  row.snapshot!.jobs.waiting[0].priority = 4
  draw(row)
  const active = get('#running .ticket')
  const next = get('#waiting .ticket')
  assert.equal(active.dataset.priority, '+8')
  assert.equal(next.dataset.priority, '+4')
  assert.match(next.title, /Priorytet bazowy 4$/)
  assert.match(next.getAttribute('aria-label')!, /Priorytet bazowy 4/)
  assert.equal(get('#running .priority').textContent, 'Poza listą · 8')
  assert.equal(get('#waiting .priority').textContent, 'Poza listą · 4')
  assert.match(get('#waiting .priority').title, /bez dodatku za czas/)
  assert.match(get('#waiting .priority').getAttribute('aria-label')!, /4/)
  row.priorityLevels = '8=Pilny,4=Normalny'
  draw(row)
  draw.tick()
  assert.match(active.title, /Priorytet bazowy 8 · Pilny$/)
  assert.match(next.title, /Priorytet bazowy 4 · Normalny$/)
  assert.match(get('#running .track').title, /Priorytet bazowy 8 · Pilny/)
  assert.match(get('#graph [data-ticket="14"]').title, /Priorytet bazowy 4 · Normalny/)
  assert.equal(get('#running .priority').textContent, 'Pilny')
  assert.equal(get('#waiting .priority').textContent, 'Normalny')
  assert.doesNotMatch(get('#waiting .priority').title, /bez dodatku za czas/)
  assert.equal(row.snapshot!.jobs.running[0].priority, 8)
  assert.equal(row.snapshot!.jobs.waiting[0].priority, 4)
})

test('waiting credit comes from the machine while the editable priority remains the base value', t => {
  const { doc, get } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const m = machine()
  const job = m.snapshot!.jobs.waiting[0]
  Object.assign(job, { priority: 4, priority_bonus: 10, effective_priority: 14 })
  draw(m)
  const ticket = get('#waiting .ticket')
  assert.equal(ticket.dataset.priority, '+4')
  assert.match(ticket.title, /4 \+ 10 za czekanie = 14/)
  assert.match(get('#waiting .priorityScore').textContent!, /4 \+ 10 za czekanie = 14/)
  assert.match(get('#graph [data-ticket="14"]').title, /4 \+ 10 za czekanie = 14/)
  assert.match(get('#waiting .priority').title, /Priorytet bazowy 4/)
  Object.assign(job, { priority_bonus: 0, effective_priority: 4 })
  draw(m)
  assert.ok(get('#waiting .priorityScore').hidden)
  assert.doesNotMatch(ticket.title, /za czekanie/)
})

test('refresh keeps priority zero distinct from a missing value and updates a collapsed row in place', t => {
  const { doc, get } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const m = machine()
  const job = m.snapshot!.jobs.waiting[0]
  job.priority = 0
  draw(m)
  const ticket = get('#waiting .ticket')
  assert.equal(ticket.dataset.priority, 'Normalny')
  assert.equal(ticket.dataset.points, '0')
  assert.match(ticket.title, /Priorytet bazowy 0 · Normalny/)
  job.priority = -1
  draw(m)
  assert.equal(ticket.dataset.priority, '-1')
  assert.equal(ticket.dataset.points, '-1')
  assert.match(ticket.title, /Priorytet bazowy -1 · Niski/)
  job.priority = null
  draw(m)
  assert.equal(get('#waiting .ticket'), ticket)
  assert.equal(ticket.dataset.priority, '—')
  assert.equal(ticket.dataset.points, '—')
  assert.match(ticket.title, /Brak danych o priorytecie/)
  assert.doesNotMatch(ticket.title, /Niski|Normalny/)
  assert.equal(ticket.getAttribute('aria-expanded'), 'false')
})

test('a clock tick preserves the focused input, anchors, graph, selection and scroll', t => {
  const { doc, get } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const row = machine()
  draw(row)
  const s = row.snapshot!
  const main = get('main')
  main.scrollTop = 34
  const graph = get('#graph button')
  const control = get('#waiting .priority')
  control.focus()
  const before = get('article time').textContent
  s.status.sampled_at++
  s.status.free_ram_gb = null
  draw(row)
  assert.notEqual(get('article time').textContent, before)
  assert.equal(get('#graph button'), graph)
  assert.equal(main.scrollTop, 34)
  assert.equal(doc.activeElement, control)
  s.status.paused = true
  s.graph.edges = []
  s.jobs.waiting[0].priority = null
  draw(row)
  assert.equal(get('#waiting .priority'), control)
  assert.match(get('#state').textContent!, /wstrzymana/)
  assert.ok(get('#dependencies').hidden)
  draw(machine('local'))
  assert.equal(main.scrollTop, 0)
  draw({ ...row, snapshot: null })
  assert.ok(main.hidden)
})

test('expanded rows show the brief as text and remove it when refreshed from a legacy source', t => {
  const { get, doc, click } = panelDOM(t)
  const host = machine()
  const job = host.snapshot!.jobs.waiting[0]
  job.display_name = 'Check invoice totals'
  job.description = 'Compare <b>totals</b>. List mismatches.'
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  draw(host)
  assert.equal(get('#waiting .label').textContent, job.display_name)
  assert.ok(get('#waiting .jobDetails').hidden)
  click('#waiting article')
  const detail = get('#waiting .jobDescription')
  assert.equal(doc.querySelectorAll('#waiting .jobDescription').length, 1)
  assert.ok(!get('#waiting .jobDetails').hidden && !detail.hidden)
  assert.equal(detail.textContent, job.description)
  assert.equal(detail.childElementCount, 0)
  delete job.description
  draw(host)
  assert.equal(detail.textContent, '')
  assert.ok(detail.hidden)
})

test('a ticket without a worktree explains why no agent can open and updates in place', t => {
  const { get, doc, click } = panelDOM(t)
  const host = machine()
  host.worktrees = {}
  const job = host.snapshot!.jobs.waiting[0]
  job.worktree = job.branch = null
  host.spaces = [{ id: 'win', name: 'Rain timing', path: worker.path, hostId: 'runtime:peer' }]
  const calls: string[] = []
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit, request => calls.push(request.workspace))
  draw(host)
  const title = get('#waiting .label')
  assert.ok(!title.classList.contains('linked'))
  assert.match(get('#waiting .owner').textContent!, /Brak powiązania/)
  assert.match(get('#waiting .owner').title, /omq:ctx_/)
  click('#waiting .label')
  assert.ok(!get('#waiting .jobDetails').hidden)
  click('#waiting article')
  assert.ok(get('#waiting .jobDetails').hidden)
  assert.deepEqual(calls, [])
  job.dispatchId = worker.dispatchId
  draw(host)
  assert.ok(get('#waiting .label') === title)
  assert.ok(title.classList.contains('linked'))
  assert.equal(get('#waiting .owner').title, '')
  click('#waiting article')
  assert.deepEqual(calls, [])
  click('#waiting .label')
  assert.ok(!get('#waiting .jobDetails').hidden)
  assert.deepEqual(calls, ['win'])
})
test('the expanded running card compares the same estimate as the timeline and ticks locally', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  let now = 0
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit, undefined, () => now)
  const host = machine()
  const current = host.snapshot!.jobs.running[0]
  current.since = host.snapshot!.status.sampled_at - 703
  current.history_seconds = 432
  draw(host)
  click('#running .disclosure')
  assert.match(get('#running .comparison').textContent!, /7:12.*11:43.*\+4:31/s)
  assert.match(get('#running .timeSource').textContent!, /Mediana/)
  assert.ok(get('#waiting .comparison').hidden)
  now += 1000
  draw.tick()
  assert.match(get('#running .comparison').textContent!, /11:44.*\+4:32/s)
  Object.assign(current, { estimate_seconds: 900, initial_seconds: 300, estimate_author: 'Tester' })
  draw(host)
  assert.match(get('#running .timeSource').textContent!, /Tester.*5:00/)
  assert.match(get('#running .comparison').textContent!, /15:00.*11:44.*3:16/s)
  assert.doesNotMatch(get('#running .comparison').textContent!, /\+3:16/)
  delete current.estimate_seconds
  delete current.history_seconds
  draw(host)
  assert.ok(get('#running .comparison').hidden)
})

test('a ticket card edits the latest estimate in its own row and disables it on stale data', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const host = machine()
  const seen: number[] = []
  const draw = machineView(doc, unexpectedEdit, (_, job, row) => {
    assert.ok(row === get('#waiting .jobDetails'))
    seen.push(job.estimate_seconds!)
  })
  draw(host)
  const control = get('#waiting .editEstimate')
  host.snapshot!.jobs.waiting[0].estimate_seconds = 4805
  draw(host)
  assert.equal(get('#waiting .estimate').textContent, '~80:05')
  assert.match(control.textContent!, /1 godz\. 20 min 5 s/)
  assert.ok(get('#waiting .estimate').title.includes(control.textContent!))
  host.snapshot!.jobs.waiting[0].estimate_seconds = 120
  draw(host)
  assert.equal(get('#waiting .editEstimate'), control)
  assert.match(control.textContent!, /2 min/)
  click('#waiting .disclosure')
  click('#waiting .editEstimate')
  assert.deepEqual(seen, [120])
  host.error = 'Down'
  draw(host)
  assert.ok(control.hasAttribute('disabled'))
})

test('job summaries avoid zero reservations while preserving unknown resources and actual progress', t => {
  const { get, doc, click } = panelDOM(t)
  const host = machine()
  const job = host.snapshot!.jobs.waiting[0]
  Object.assign(job, { exclusive: true, cores: 0, mem_gb: 0, gpu_slots: 0 })
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  draw(host)
  assert.equal(get('#waiting .compactMode use').getAttribute('href'), '#lock')
  assert.ok(get('#waiting .jobDetails').hidden)
  for (const selector of ['.wait', '.kind', '.mode', '.owner', '.editEstimate', '.resources']) {
    assert.ok(get('#waiting .jobDetails').contains(get('#waiting ' + selector)))
  }
  click('#waiting .duration')
  assert.ok(!get('#waiting .jobDetails').hidden)
  assert.ok(get('#waiting .resources').hidden)
  Object.assign(job, { exclusive: false, cores: 2, gpu_slots: null })
  draw(host)
  assert.equal(get('#waiting .compactMode use').getAttribute('href'), '#group')
  assert.ok(!get('#waiting .resources').hidden)
  assert.ok(get('#waiting .ram').parentElement!.hidden)
  assert.ok(!get('#waiting .gpu').parentElement!.hidden)
  assert.equal(get('#waiting .gpu').textContent, 'GPU × —')
})

test('only expanded cards show a description and refresh clears stale text', ctx => {
  const { doc, get, click } = panelDOM(ctx)
  const render = machineView(doc, unexpectedEdit, unexpectedEdit)
  const m = machine()
  const job = m.snapshot!.jobs.running[0]
  job.display_name = 'Restore'
  job.description = 'Check <img> after recovery.'
  render(m)
  const line = get('#running .jobDescription')
  assert.equal(line.textContent, job.description)
  assert.equal(line.querySelector('img'), null)
  assert.equal(line.hidden, false)
  assert.ok(get('#running .jobDetails').contains(line))
  assert.ok(get('#running .jobDetails').hidden)
  click('#running .disclosure')
  assert.ok(!get('#running .jobDetails').hidden)
  delete job.description
  job.display_name = 'Restore — Verify all photos'
  render(m)
  assert.equal(get('#running .label').textContent, 'Restore')
  assert.equal(line.textContent, 'Verify all photos')
  click('#running .disclosure')
  assert.ok(get('#running .jobDetails').hidden)
  delete job.display_name
  render(m)
  assert.ok(line.hidden)
  assert.equal(line.textContent, '')
})

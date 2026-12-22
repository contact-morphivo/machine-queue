import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { panelDOM } from './dom.fixture.ts'
import { machine, worker } from '../queue.fixture.ts'
import { sections } from './sections.ts'
import type { Focus } from '../protocol.ts'

test('each outcome shows the original interval and the actual final attempt', ctx => {
  const { doc, click, get } = panelDOM(ctx)
  const m = machine()
  const render = sections(doc, () => {})
  const result = { id: 'a', ticket: 1, label: 'Run', class: 'job', outcome: 'succeeded' as const, attempt: 2,
    ended_at: 1400, runtime_seconds: 300, wait_seconds: 7, initial_seconds: 120, estimate_seconds: 150,
    initial_uncertainty_seconds: 36, within_initial_estimate: true, attempt_runtime_seconds: 145 }
  m.snapshot!.history = [result]
  render(m, [m])
  click('#showHistory')
  assert.match(get('#past').textContent!, /2:25.*±36 s.*przedziale/s)
  result.within_initial_estimate = false
  render(m, [m])
  assert.match(get('#past').textContent!, /poza przedziałem/)
  assert.doesNotMatch(get('#past').textContent!, /wyłączność/)
  m.snapshot!.history = [{ ...result, exclusive_reason: 'Profiles every core.', light_overlap: [2] }]
  render(m, [m])
  assert.match(get('#past').textContent!, /Na wyłączność, bo: Profiles every core\. · Obok działała lekka praca: #2/)
})

test('history stays machine-specific while the review list can navigate across hosts without sending decisions', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const list = [machine(), machine("local")]
  const opened: Focus[] = []
  const render = sections(doc, target => opened.push(target))
  list[0].spaces = [{ id: 'win', name: 'Preview', hostId: 'runtime:peer', path: worker.path }]
  const a = list[0].snapshot!
  const b = list[1].snapshot!
  a.history = [{ id: 'one', label: '<b>Run</b>', ticket: 4, attempt: 2, class: 'render', initial_seconds: 40,
    estimate_seconds: 60, ended_at: 1700, runtime_seconds: 65, wait_seconds: 15, outcome: 'succeeded', exit_code: 0 }]
  a.reviews = [{ id: 'a', dispatchId: worker.dispatchId, requester: 'Alice', impact: 'Next', question: 'Approve frame?' }]
  b.reviews = [{ id: 'a', requester: 'Evan', impact: 'Build', question: 'Ready?' }]
  render(list[0], list)
  click('#showHistory')
  assert.match(get('#past').textContent!, /<b>Run<\/b>/)
  assert.match(get('#past').textContent!, /1:05/)
  assert.match(get('#past').textContent!, /\+0:25/)
  a.history[0].display_name = 'Zapis deszczu'
  a.history[0].description = 'Compare <b>two</b> samples.'
  a.history[0].runtime_seconds = 22
  render(list[0], list)
  assert.match(get('#past').textContent!, /Zapis deszczu/)
  assert.equal(get('#past .jobDescription').textContent, a.history[0].description)
  assert.equal(doc.querySelector('#past .jobDescription b'), null)
  assert.match(get('#past').textContent!, /−0:18/)
  a.history[0].initial_seconds = null
  render(list[0], list)
  assert.doesNotMatch(get('#past').textContent!, /−0:18/)
  render(list[1], list)
  assert.ok(!get('#past').textContent!.includes('Run'))
  assert.ok(!get('#showHistory').hidden)
  assert.ok(get('#overview').hidden)
  assert.ok(!get('#past').hidden)
  click('#showReviews')
  assert.match(get('#inbox').textContent!, /Evan/)
  assert.equal(doc.querySelectorAll('#reviewPane input').length, 0)
  assert.match(get('#inbox').textContent!, /Alice/)
  assert.equal(doc.querySelectorAll('#inbox button').length, 1)
  assert.match(get('#inbox .openWorker').textContent!, /Odpowiedz.*Preview/)
  click('#inbox .openWorker')
  assert.deepEqual(opened, [{ machine: 'peer', workspace: 'win', reviewId: 'a' }])
  assert.equal(get('#showReviews').dataset.problems, '2')
  list[0].workers.push({ ...worker, dispatchId: 'other' })
  render(list[1], list)
  assert.match(get('#inbox').textContent!, /Alice.*rozmow|rozmow.*Alice/s)
  list[0].workers = []
  render(list[1], list)
  assert.equal(doc.querySelectorAll('#inbox button').length, 0)
  list[0].workers = [worker]
  render(list[1], list)
  assert.equal(doc.querySelectorAll('#inbox button').length, 1)
  list[0].spaces![0].badge = 'lab PC'
  render(list[1], list)
  assert.equal(doc.querySelectorAll('#inbox button').length, 1)
  assert.match(get('#inbox .openWorker').title, /lab PC/)
  assert.doesNotMatch(get('#inbox .openWorker').textContent!, /↗/)
  click('#inbox .openWorker')
  assert.deepEqual(opened.at(-1), { machine: 'peer', workspace: 'win', reviewId: 'a' })
  list[0].spaces = []
  render(list[1], list)
  assert.equal(doc.querySelectorAll('#inbox button').length, 0)
  click('#showQueue')
  assert.ok(!get('#overview').hidden)
})

test('history and the human inbox keep their tabs and selection across provider versions', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const m = machine()
  const state = m.snapshot!
  const draw = sections(doc)
  draw(m, [m])
  assert.ok(!get('#sections').hidden)
  assert.ok(!get('#overview').hidden)
  assert.match(get('#inbox').textContent!, /Brak zgłoszonych/)
  assert.match(get('#past').textContent!, /sesji/)
  state.reviews = []
  draw(m, [m])
  assert.ok(!get('#sections').hidden)
  assert.ok(!get('#showReviews').hidden)
  assert.ok(!get('#showHistory').hidden)
  click('#showReviews')
  assert.match(get('#reviewPane').textContent!, /Brak zgłoszonych/)
  state.history = []
  delete state.reviews
  draw(m, [m])
  assert.ok(!get('#showReviews').hidden)
  assert.ok(!get('#reviewPane').hidden)
  state.jobs.running[0].manual = true
  draw(m, [m])
  assert.equal(get('#showReviews').dataset.problems, '1')
  assert.match(get('#inbox').textContent!, /Test ręczny/)
  assert.match(get('#inbox').textContent!, /#14/)
  state.jobs.running = []
  draw(m, [m])
  assert.equal(get('#showReviews').dataset.problems, undefined)
  assert.match(get('#reviewPane').textContent!, /Brak zgłoszonych/)
  click('#showHistory')
  assert.equal(get('#past').textContent, 'Brak zakończonych zadań.')
  delete state.history
  draw(m, [m])
  assert.ok(!get('#sections').hidden)
  assert.ok(get('#overview').hidden)
  assert.ok(!get('#past').hidden && get('#reviewPane').hidden)
  assert.equal(get('#showHistory').getAttribute('aria-pressed'), 'true')
  state.observed = [{ id: 'm-2', label: '<b>Preview</b>', ticket: 2, since: 500, last_seen: 800, estimate_seconds: 360 }]
  draw(m, [m])
  assert.match(get('#past').textContent!, /<b>Preview<\/b>/)
  assert.match(get('#past').textContent!, /5:00/)
  assert.match(get('#past').textContent!, /6:00/)
  assert.doesNotMatch(get('#past').textContent!, /Sukces|Zakończone/)
  state.history = []
  draw(m, [m])
  assert.equal(get('#past').textContent, 'Brak zakończonych zadań.')
})

test('missing navigation and a missing worker never turn a question into an approval control', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const host = machine()
  const state = host.snapshot!
  const draw = sections(doc)
  const render = () => draw(host, [host])
  render()
  const empty = [get('#inbox').textContent, get('#past').textContent]
  state.reviews = []
  state.history = []
  render()
  render()
  assert.equal(get('#inbox').textContent, empty[0])
  assert.notEqual(get('#past').textContent, empty[1])
  assert.equal(get('#historyList').children.length, 1)
  assert.ok(get('#historyStats').hidden)
  state.history.push({ ticket: 1, ended_at: 20, id: 'a', class: 'build', label: 'First',
    wait_seconds: 0, runtime_seconds: 0, outcome: 'unconfirmed', attempt: 1 })
  state.reviews.push({ id: 'b', question: 'Approve?', requester: 'User', impact: 'Queue' })
  render()
  click('#showReviews')
  assert.ok(get('#past').textContent!.includes('—'))
  assert.match(get('#inbox').textContent!, /Orca/)
  assert.equal(doc.querySelectorAll('#inbox button').length, 0)
  host.spaces = [{ id: 'w', name: 'Preview', path: worker.path, hostId: 'runtime:peer' }]
  state.reviews[0].dispatchId = worker.dispatchId
  render()
  assert.match(get('#inbox').textContent!, /Preview/)
  assert.equal(doc.querySelectorAll('#inbox button').length, 0)
})

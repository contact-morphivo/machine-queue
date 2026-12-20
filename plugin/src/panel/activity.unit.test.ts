import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { sample } from '../queue.fixture.ts'
import { panelDOM } from './dom.fixture.ts'
import { setLanguage } from '../messages.ts'
import { historySummary } from './activity.ts'

const results = {
  sampled_at: 150_000, hourly: [...Array<number>(22).fill(0), 5, 2],
  succeeded: 7, failed: 1, cancelled: 2, unconfirmed: 1, retried: 1, samples: 4, slower: 3,
  tolerance_percent: 20, median_error_percent: 12.5, within: 3, median_wait_seconds: 181
}

test('interval accuracy counts only successful outcomes with recorded bounds and honors the server window', ctx => {
  const { get } = panelDOM(ctx)
  const root = get('#historyStats')
  const s = sample()
  const render = historySummary(root)
  s.status.activity = { ...results, interval_hits: 1, interval_samples: 2 }
  render(s)
  assert.match(root.textContent!, /przedziale.*50%.*1.*2/s)
  s.status.activity.interval_hits = 3
  render(s)
  assert.doesNotMatch(root.textContent!, /przedziale/)
  delete s.status.activity
  const job = { id: 'a', label: 'Test', class: 'job', ticket: 4, attempt: 1, initial_seconds: 60,
    ended_at: 1450, runtime_seconds: 65, wait_seconds: 2, outcome: 'succeeded' as const }
  s.history = [job, { ...job, within_initial_estimate: true }, { ...job, outcome: 'failed', within_initial_estimate: false }]
  render(s)
  assert.match(root.textContent!, /przedziale.*100%.*1.*1/s)
})

test('hourly bars, sample size and the original estimate are tied to the selected host', ctx => {
  const { get } = panelDOM(ctx)
  const root = get('#historyStats')
  const s = sample()
  const render = historySummary(root)
  s.status.activity = results
  setLanguage('pl')
  render(s)
  assert.equal(get('.trend').children.length, 24)
  assert.match(get('.trend').lastElementChild!.getAttribute('title')!, /2/)
  assert.match(root.textContent!, /12,5%/)
  assert.match(root.textContent!, /3:01/)
  assert.match(root.textContent!, /3 z 4/)
  assert.match(root.textContent!, /Trafność estymat/)
  const chart = get('.trend')
  render(s)
  assert.equal(chart, get('.trend'))
  setLanguage('en')
  render(s)
  assert.match(root.textContent!, /12.5%/)
  assert.match(root.textContent!, /original estimate/i)
  assert.match(root.textContent!, /retried/i)
  assert.match(root.textContent!, /3 of 4/)
  assert.match(root.textContent!, /4 of 7 successful jobs/)
  assert.match(root.textContent!, /Within ±20%/)
  assert.doesNotMatch(root.textContent!, /\d+\s*\/\s*\d+/)
  s.status.activity = { ...results, median_wait_seconds: 35 }
  render(s)
  assert.match(root.textContent!, /35 s/)
  s.status.activity = { ...results, hourly: Array<number>(24).fill(0), succeeded: 0,
    samples: 0, within: 0, slower: 0, retried: 0, median_error_percent: null, median_wait_seconds: null }
  render(s)
  assert.match(root.textContent!, /No successful jobs with an initial estimate/)
  assert.doesNotMatch(root.textContent!, /NaN|Infinity|12.5|3:01/)
  render(null)
  assert.ok(root.hidden)
  assert.equal(root.textContent, '')
})

test('incomplete session data shows lower bounds and keeps unknown outcomes out of success counts', ctx => {
  const { get } = panelDOM(ctx)
  setLanguage('en')
  const root = get('#historyStats')
  const s = sample()
  const render = historySummary(root)
  s.status.sampled_at = 100_000
  s.observed = [
    { id: 'one', ticket: 1, last_seen: 100_000, since: 99_700, label: 'work', estimate_seconds: 200 },
    { id: 'two', ticket: 2, last_seen: 96_400, since: 96_000, label: 'other', estimate_seconds: 420 },
    { id: 'three', ticket: 3, last_seen: 95_000, since: 94_000, label: 'unknown' },
    { id: 'old', ticket: 4, last_seen: 1_000, since: 500, label: 'old' }
  ]
  render(s)
  assert.ok(!root.querySelector('dl'))
  assert.match(root.textContent!, /Unknown outcomes · 3/)
  assert.match(root.textContent!, /last seen.*1 of 2.*longer than planned/i)
  assert.doesNotMatch(root.textContent!, /succeeded|accuracy|completed/i)
  s.status.sampled_at += 86_400
  render(s)
  assert.ok(root.hidden)
  s.status.sampled_at -= 86_400
  s.observed[0].estimate_seconds = null
  s.observed[1].estimate_seconds = null
  render(s)
  assert.doesNotMatch(root.textContent!, /planned|estimate|—/)
  s.history = []
  render(s)
  assert.ok(root.hidden)
  s.status.activity = { ...results, hourly: [-1] }
  render(s)
  assert.ok(root.hidden)
})

test('session observations never present a repeated hour and day count as completed work', ctx => {
  const { get } = panelDOM(ctx)
  const root = get('#historyStats')
  const s = sample()
  const render = historySummary(root)
  s.status.sampled_at = 100_000
  s.observed = Array.from({ length: 13 }, (_, i) => ({
    id: String(i), ticket: i + 1, last_seen: 100_000, since: 99_700, label: 'work', estimate_seconds: i < 2 ? 200 : 300
  }))
  setLanguage('en')
  render(s)
  assert.match(root.textContent!, /Unknown outcomes · 13/)
  assert.match(root.textContent!, /2 of 13 jobs with estimates had run longer than planned/)
  assert.doesNotMatch(root.textContent!, /Already over|last hour|2 ?\/ ?13/i)
  setLanguage('pl')
  render(s)
  assert.match(root.textContent!, /2 z 13 zadań/)
  s.observed = s.observed.slice(2)
  render(s)
  assert.match(root.textContent!, /żadne/i)
  setLanguage('en')
})

test('invalid success and retry totals cannot appear as confirmed accuracy', ctx => {
  const { get } = panelDOM(ctx)
  const root = get('#historyStats')
  const s = sample()
  const render = historySummary(root)
  for (const invalid of [{ median_error_percent: -2 }, { median_error_percent: null },
    { median_error_percent: NaN }, { retried: 8 }, { tolerance_percent: 101 },
    { within: 7 }, { slower: -1 }, { hourly: Array(24).fill(0) }, { median_wait_seconds: -1 }]) {
    s.status.activity = { ...results, ...invalid }
    render(s)
    assert.ok(root.hidden)
  }
})

test('a provider with bounded history only counts available records and can omit failure details', ctx => {
  const { get } = panelDOM(ctx)
  const root = get('#historyStats')
  const s = sample()
  const render = historySummary(root)
  setLanguage('en')
  s.history = [{ id: 'one', ticket: 1, label: 'run', outcome: 'succeeded', ended_at: 1300,
    wait_seconds: 20, runtime_seconds: 10, initial_seconds: 8, attempt: 1, class: 'build' }]
  render(s)
  assert.match(root.textContent!, /only the results sent by this machine/i)
  assert.equal(root.querySelector('dd')!.textContent, '1')
  assert.equal(root.querySelectorAll('.trend span').length, 24)
  assert.match(root.textContent!, /20 s/)
  assert.match(root.textContent!, /25%/)
  assert.match(root.textContent!, /1 of 1 ran longer/)
  assert.match(root.textContent!, /0 of 1/)
  s.status.activity = { ...results, failed: 0, cancelled: 0, unconfirmed: 0, retried: 0 }
  render(s)
  assert.doesNotMatch(root.textContent!, /Failed|Cancelled|Retried/)
  s.status.activity = { ...results, samples: 8 }
  render(s)
  assert.match(root.textContent!, /only the results sent by this machine/i)
})

test('partial pages show failures even without successes, and keep estimates tied to the original plan', ctx => {
  const { get } = panelDOM(ctx)
  const root = get('#historyStats')
  const s = sample()
  const render = historySummary(root)
  const end = 100_000
  s.status.sampled_at = end
  const job = { id: 'one', ticket: 1, label: 'run', outcome: 'succeeded', ended_at: end,
    wait_seconds: 20, runtime_seconds: 120, initial_seconds: 100, estimate_seconds: 150, attempt: 2, class: 'build' } as const
  s.history = [{ ...job, outcome: 'failed' }, { ...job, id: 'x', ticket: 2, outcome: 'cancelled' },
    { ...job, id: 'y', ticket: 3, outcome: 'unconfirmed' }, { ...job, ended_at: end + 1 },
    { ...job, ended_at: end - 86_400 }]
  setLanguage('en')
  render(s)
  assert.match(root.textContent!, /Failed 1.*Cancelled 1.*Outcome unknown 1/i)
  assert.match(root.textContent!, /No successful jobs/)
  assert.doesNotMatch(root.textContent!, /Retried|NaN|Infinity/)
  s.history.push({ ...job, ticket: 4, id: 'a' }, { ...job, ticket: 5, id: 'b', wait_seconds: 40,
    runtime_seconds: 90, ended_at: end - 3600, attempt: 1 },
    { ...job, ticket: 6, id: 'c', wait_seconds: 35, initial_seconds: null, attempt: 1, ended_at: end - 86_399 })
  render(s)
  assert.deepEqual([...root.querySelectorAll('dd')].map(element => element.textContent), ['1', '3', '35 s', '15%', '2 of 2'])
  assert.match(root.textContent!, /Retried 1/)
  assert.match(root.textContent!, /1 of 2 ran longer/)
  assert.match(get('.trend').firstElementChild!.getAttribute('title')!, /1 successful/)
  s.history = []
  render(s)
  assert.ok(root.hidden)
})

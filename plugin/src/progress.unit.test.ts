import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { median, reports } from './progress.ts'
import { sample } from './queue.fixture.ts'
import { history } from './constants.ts'
import type { Entry } from './protocol.ts'

test('median uses both central values and preserves chronological order', () => {
  assert.throws(() => median([]), RangeError)
  const times = [90, 2, 1, 3]
  assert.equal(median(times), 2.5)
  assert.deepEqual(times, [90, 2, 1, 3])
  assert.equal(median([3, 5, 1]), 3)
})

test('session history only records former runners, keeps the last measurement and yields to recorded results', () => {
  const book = reports()
  const state = sample()
  const job = state.jobs.running[0]
  job.display_name = 'Warm up'
  job.description = 'Prepare the renderer for measurement.'
  assert.ok(book.record(state, { ticket: job.ticket, estimate_seconds: 250 }).ok)
  const observe = () => book.observe('local', state).observed
  assert.deepEqual(observe(), [])
  state.status.sampled_at += 20
  const last = state.status.sampled_at
  state.jobs.waiting = []
  assert.deepEqual(observe(), [])
  state.jobs.running = []
  state.status.sampled_at += 3
  const seen = observe()!
  assert.equal(seen.length, 1)
  assert.equal(seen[0].display_name, 'Warm up')
  assert.equal(seen[0].description, job.description)
  assert.equal(seen[0].last_seen, last)
  assert.equal(seen[0].estimate_seconds, 250)
  assert.ok(!('exit_code' in seen[0]))
  assert.deepEqual(observe(), seen)
  assert.deepEqual(book.observe('peer', state).observed, [])
  state.jobs.running = [job]
  assert.deepEqual(observe(), [])
  state.jobs.running = []
  state.history = []
  assert.equal(observe(), undefined)
})

test('completed legacy jobs with no display name or runtime hint still cross the strict Orca JSON bridge', () => {
  const book = reports()
  const state = sample()
  book.observe('peer', state)
  state.jobs.running = []
  const result = book.observe('peer', state)
  assert.equal(result.observed!.length, 1)
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)))
})

test('bounded session history never declares a listed or unconfirmed process finished', () => {
  const book = reports()
  const state = sample()
  const job = state.jobs.running[0]
  const observe = () => book.observe('local', state).observed!
  observe()
  state.jobs.running[0] = { ...job, alive: false }
  assert.deepEqual(observe(), [])
  state.jobs.running = []
  assert.equal(observe()[0].ticket, job.ticket)
  for (let ticket = 1; ticket <= history.recent + 1; ticket++) {
    state.jobs.running = [{ ...job, ticket }]
    state.status.sampled_at++
    observe()
  }
  state.jobs.running = []
  const rows = observe()
  assert.equal(rows.length, history.recent)
  assert.equal(rows[0].ticket, history.recent + 1)
  assert.equal(rows.at(-1)?.ticket, 2)
})

test('only successful single attempts with the same project, profile, type and host inform the agent', () => {
  const book = reports()
  const state = sample()
  const query = { project_id: 'p', class: 'build', profile: 'large' }
  const job = state.jobs.running[0]
  Object.assign(job, query)
  const entry = (n: number): Entry => ({ ...query, ticket: n, id: String(n), label: 'Build', attempt: 1,
    ended_at: n, wait_seconds: 300, runtime_seconds: n, outcome: 'succeeded' })
  state.history = [entry(35), entry(30), { ...entry(25), project_id: 'p2' }, { ...entry(26), class: 'lint' },
    { ...entry(27), profile: 'huge' }, { ...entry(28), attempt: 2 }, { ...entry(29), outcome: 'failed' }]
  const read = () => book.observe('peer', state).jobs.running[0]
  read()
  assert.equal(read().history_seconds, undefined)
  assert.equal(book.suggest({ ...query, machine: 'peer' }), null)
  state.history.push(entry(120))
  assert.equal(read().history_samples, 3)
  assert.equal(read().history_seconds, 35)
  assert.equal(book.suggest(query), null)
  assert.deepEqual(book.suggest({ ...query, machine: 'peer' }), {
    seconds: 35, samples: 3, min: 30, max: 120, source: 'completed'
  })
  state.history = Array.from({ length: history.keep + 1 }, (_, index) => entry(index + 1))
  assert.equal(read().history_samples, history.keep)
  assert.equal(book.suggest({ ...query, machine: 'peer' })?.min, 2)
  state.history = []
  assert.equal(read().history_seconds, undefined)
})

test('a provider-owned estimate takes precedence over a previously reported local hint', () => {
  const book = reports()
  const state = sample()
  const offer = { ticket: 13, estimate_seconds: 20 }
  assert.ok(book.record(state, offer).ok)
  state.status.mode = 'shortest'
  state.jobs.running[0].estimate_seconds = null
  assert.equal(book.record(state, offer).ok, false)
  assert.ok(book.record(state, { ticket: 13, progress: { done: 1, total: 2 } }).ok)
  const current = book.observe('local', state).jobs.running[0]
  assert.equal(current.estimate_seconds, null)
  assert.equal(current.progress?.done, 1)
})

test('work units are scoped to a live process, never written to the source or copied to another machine', () => {
  const book = reports()
  const state = sample()
  const running = state.jobs.running[0]
  const progress = { done: 2, total: 3, stage: 'Second pass' }
  assert.ok(book.record(state, { ticket: 13, progress }).ok)
  assert.equal(running.progress, undefined)
  assert.equal(book.observe('peer', state).jobs.running[0].progress, undefined)
  assert.deepEqual(book.observe('local', state).jobs.running[0].progress, progress)
  running.pid++
  assert.equal(book.observe('local', state).jobs.running[0].progress, undefined)
  running.pid--
  assert.equal(book.observe('local', state).jobs.running[0].progress, undefined)
})

test('a dispatch hint requires a PID and cannot replace a different reported dispatch', () => {
  const state = sample()
  const book = reports()
  const report = { ticket: 14, dispatchId: 'ctx_0123456789ab' }
  assert.equal(book.record(state, report).ok, false)
  const pid = state.jobs.waiting[0].pid
  assert.ok(book.record(state, { ...report, pid }).ok)
  assert.equal(book.record(state, { ...report, pid, dispatchId: 'ctx_aaaaaaaaaaaa' }).ok, false)
  assert.equal(book.observe('local', state).jobs.waiting[0].dispatchId, report.dispatchId)
})

test('an estimate survives admission, can be removed and expires after the job leaves', () => {
  const book = reports()
  const state = sample()
  const spec = { ticket: 14, machine: 'peer', estimate_seconds: 300 }
  assert.ok(book.record(state, spec).ok)
  assert.equal(book.observe('peer', state).jobs.waiting[0].estimate_seconds, 300)
  const job = state.jobs.waiting.pop()!
  state.jobs.running = [{ ...job, since: job.since + 1 }]
  assert.equal(book.observe('peer', state).jobs.running[0].estimate_seconds, 300)
  assert.ok(book.record(state, { ...spec, estimate_seconds: null }).ok)
  assert.equal(book.observe('peer', state).jobs.running[0].estimate_seconds, undefined)
  book.record(state, spec)
  book.observe('peer', { ...state, jobs: { running: [], waiting: [] } })
  assert.equal(book.observe('peer', state).jobs.running[0].estimate_seconds, undefined)
})

test('rejects stale reports, nonsensical progress, invalid stages and progress for waiting tickets', () => {
  const book = reports()
  const state = sample()
  const progress = { done: 1, total: 4 }
  const spec = { ticket: 13, progress }
  for (const data of [{}, { ...spec, ticket: 77 }, { ...spec, pid: 3 }, { ...spec, ticket: 14 },
    { ticket: 13 }, { ...spec, estimate_seconds: 0 }, { ...spec, estimate_seconds: -1 },
    { ...spec, progress: { done: -1, total: 2 } }, { ...spec, progress: { done: 3, total: 2 } },
    { ...spec, progress: { done: 0, total: 0 } }, { ...spec, progress: { ...progress, stage: 'x'.repeat(500) } }
  ]) assert.equal(book.record(state, data as typeof spec).ok, false)
  state.jobs.running[0].alive = false
  assert.equal(book.record(state, spec).ok, false)
  assert.equal(book.record(null, spec).ok, false)
})

test('only close consecutive observations train the per-host median of running durations', () => {
  const book = reports()
  const state = sample()
  const job = state.jobs.running[0]
  state.jobs.waiting = []
  for (const run of [50, 900, 70]) {
    const next = structuredClone(state)
    next.status.sampled_at = job.since + run
    book.observe('local', next)
    next.jobs.running = []
    next.status.sampled_at++
    book.observe('local', next)
    job.since = next.status.sampled_at
    job.ticket++
    state.status.sampled_at = job.since
  }
  assert.equal(book.observe('local', state).jobs.running[0].history_seconds, 71)
  assert.equal(book.suggest({ class: job.class })?.source, 'observed')
  assert.equal(book.observe('peer', state).jobs.running[0].history_seconds, undefined)
  const gap = sample()
  gap.status.sampled_at += history.maxGap + state.status.sampled_at
  gap.jobs.running = []
  book.observe('local', gap)
  assert.equal(book.observe('local', state).jobs.running[0].history_seconds, 71)
})

test('zero duration observations are ignored and old classes are evicted from the bounded history', () => {
  const book = reports()
  const state = sample()
  const base = state.jobs.running[0]
  const at = state.status.sampled_at
  function complete(name: string, duration: number) {
    state.jobs.running = [{ ...base, class: name, since: at - duration }]
    const result = book.observe('peer', state).jobs.running[0].history_seconds
    state.jobs.running = []
    book.observe('peer', state)
    return result
  }
  for (let n = 0; n < history.minimum; n++) assert.equal(complete('old', 0), undefined)
  assert.equal(complete('old', 1), undefined)
  for (let n = 1; n < history.minimum; n++) complete('old', 1)
  assert.equal(complete('old', 1), 1)
  for (let n = 0; n < history.classes; n++) complete('class-' + n, 2)
  assert.equal(complete('old', 1), undefined)
})

test('a standalone host owns progress, scoped estimates and history across worker restarts', () => {
  const book = reports()
  const state = sample()
  const job = state.jobs.running[0]
  const report = { ticket: job.ticket, pid: job.pid, progress: { done: 1, total: 3 } }
  assert.equal(book.record(state, report).ok, true)
  state.status.instance = 'host'
  job.history_seconds = 42
  job.progress = { done: 2, total: 9 }
  assert.deepEqual(book.observe('local', state).jobs.running[0], job)
  assert.equal(book.record(state, report).ok, false)
  assert.equal(book.suggest({ class: job.class }), null)
})

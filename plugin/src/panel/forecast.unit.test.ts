import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { setLanguage } from '../messages.ts'
setLanguage('pl')
import { forecast, runtime } from './forecast.ts'
import { job, sample } from '../queue.fixture.ts'

test('uses explicit runtime, measured units or historical median in that order', () => {
  const hinted = { ...job, history_seconds: 60, progress: { done: 2, total: 5 } }
  assert.deepEqual(runtime({ ...hinted, estimate_seconds: 90 }, 20), { seconds: 90, basis: 'Czas podany dla tego zadania' })
  assert.match(runtime({ ...hinted, estimate_seconds: 90, estimate_author: 'Alice' }, 20)!.basis, /Alice/)
  assert.deepEqual(runtime(hinted, 20), { seconds: 50, basis: 'Według postępu' })
  assert.equal(runtime({ ...job, history_seconds: 60 }, 0)?.seconds, 60)
  assert.equal(runtime({ ...job, progress: { done: 0, total: 2 } }, 20), undefined)
  assert.equal(runtime(job, 0), undefined)
})

test('only the host sets start times and retries reset the estimated remaining time independently of job age', () => {
  const state = sample()
  state.status.mode = 'throughput'
  state.status.forecast_seconds = 500
  Object.assign(state.jobs.running[0], { estimated_start: 500, estimated_end: 1610, estimate_seconds: 120, attempt_since: 1490 })
  Object.assign(state.jobs.waiting[0], { estimated_start: 1710, estimated_end: 2000, estimate_seconds: 290 })
  const result = forecast(state)
  assert.equal(result.seconds, 500)
  assert.deepEqual(result.rows.map(r => [r.start, r.end]), [[0, 110], [210, 500]])
  state.status.forecast_end = 2000
  state.status.sampled_at += 5
  assert.equal(forecast(state).seconds, 495)
  state.status.forecast_end = null
  assert.equal(forecast(state).seconds, undefined)
  state.status.forecast_seconds = null
  state.jobs.waiting[0].estimated_start = null
  state.jobs.waiting[0].estimated_end = null
  assert.equal(forecast(state).rows[1].start, undefined)
  assert.equal(forecast(state).seconds, undefined)
})

function chain() {
  const state = sample()
  state.status.sampled_at = job.since + 20
  state.jobs.running[0].estimate_seconds = 100
  state.jobs.waiting[0].estimate_seconds = 60
  return state
}

test('the host can describe offsets after a late job without giving it a fictitious end', () => {
  const state = chain()
  state.status.mode = 'shortest'
  state.status.relative_after = [13]
  state.status.forecast_seconds = null
  const run = state.jobs.running[0]
  run.estimate_seconds = 10
  const wait = state.jobs.waiting[0]
  Object.assign(wait, { relative_start_seconds: 10, relative_end_seconds: 70 })
  const model = forecast(state)
  assert.equal(model.seconds, undefined)
  assert.equal(model.relative, 70)
  assert.equal(model.after, '#13')
  assert.deepEqual(model.rows.map(r => [r.start, r.end]), [[undefined, undefined], [10, 70]])
  delete wait.relative_end_seconds
  assert.equal(forecast(state).relative, undefined)
  state.jobs.waiting.push({ ...wait, ticket: 15, relative_end_seconds: 45 })
  assert.equal(forecast(state).relative, undefined)
  state.status.relative_after = []
  assert.equal(forecast(state).after, '')
})

test('queue time follows dependencies, overlaps parallel jobs and excludes time spent waiting', () => {
  const state = chain()
  const result = forecast(state)
  assert.equal(result.seconds, 140)
  assert.equal(result.rows[0].start, 0)
  assert.equal(result.rows[0].elapsed, 20)
  assert.equal(result.rows[1].start, 80)
  assert.equal(result.rows[1].end, 140)
  state.jobs.waiting[0].waits_for = []
  state.jobs.waiting[0].why = ''
  state.graph.edges = []
  assert.equal(forecast(state).seconds, 80)
  state.jobs.running[0].waits_for = [14]
  assert.equal(forecast(state).seconds, 80)
})

test('exclusive reservations separate projected intervals for otherwise independent waiters', () => {
  const state = chain()
  const item = state.jobs.waiting[0]
  state.jobs.waiting.push({ ...item, ticket: 15, estimate_seconds: 90, exclusive: true },
    { ...item, ticket: 16, estimate_seconds: 40 })
  const { rows, seconds } = forecast(state)
  assert.deepEqual(rows.map(row => row.start), [0, 80, 140, 230])
  assert.equal(seconds, 270)
  assert.equal(forecast(state).rows[2].duration, 90)
})

test('overruns and unknown current runtimes leave a relative forecast for later jobs', () => {
  const state = chain()
  const item = state.jobs.waiting[0]
  state.jobs.waiting.push({ ...item, ticket: 15, estimate_seconds: 90 }, { ...item, ticket: 16, estimate_seconds: 40 })
  state.projected = [[14, 15], [16]]
  for (const value of [undefined, 20, 10]) {
    state.jobs.running[0].estimate_seconds = value
    const model = forecast(state)
    assert.equal(model.seconds, undefined)
    assert.equal(model.after, '#13')
    assert.equal(model.relative, 130)
    assert.deepEqual(model.rows.map(row => row.end), [undefined, 60, 90, 130])
  }
  state.jobs.running[0].waits_for = [14]
  delete state.projected
  assert.equal(forecast(state).relative, undefined)
})

test('pauses, dead jobs, external waits, cycles, unknown runtimes and overruns suppress the total', () => {
  const state = chain()
  const run = state.jobs.running[0]
  const wait = state.jobs.waiting[0]
  state.status.paused = true
  assert.equal(forecast(state).seconds, undefined)
  state.status.paused = false
  run.alive = false
  assert.equal(forecast(state).seconds, undefined)
  run.alive = true
  run.waits_for = [14]
  assert.equal(forecast(state).seconds, undefined)
  run.waits_for = []
  wait.waits_for = [99]
  assert.equal(forecast(state).seconds, undefined)
  wait.waits_for = []
  assert.equal(forecast(state).seconds, undefined)
  wait.why = ''
  run.estimate_seconds = 20
  assert.equal(forecast(state).seconds, undefined)
  delete run.estimate_seconds
  assert.equal(forecast(state).seconds, undefined)
  state.jobs.running = []
  state.jobs.waiting = []
  assert.equal(forecast(state).rows.length, 0)
})

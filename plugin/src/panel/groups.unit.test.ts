import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { sample } from '../queue.fixture.ts'
import { forecast } from './forecast.ts'
import { grouped, groupNumber } from './groups.ts'

test('partial forecasts put known starts first and preserve source ties without inventing order edges', () => {
  const s = sample()
  const base = s.jobs.waiting[0]
  s.status.mode = 'priority'
  s.jobs.waiting = [
    { ...base, ticket: 14, estimated_start: 3300, estimated_end: null },
    { ...base, ticket: 15, estimated_start: null },
    { ...base, ticket: 17, estimated_start: 2010, estimated_end: 2100 },
    { ...base, ticket: 16, estimated_start: 2010, estimated_end: 2100 }
  ]
  const order = () => forecast(s).rows.map(r => r.job.ticket)
  assert.deepEqual(order(), [13, 17, 16, 14, 15])
  assert.equal(grouped(s), s)
  assert.deepEqual(s.jobs.waiting.map(j => j.ticket), [14, 15, 17, 16])
  s.status.paused = true
  assert.deepEqual(order(), [13, 14, 15, 17, 16])
  s.status.paused = false
  s.graph.cycles = [[13, 14, 13]]
  assert.deepEqual(order(), [13, 14, 15, 17, 16])
  s.graph.cycles = []
  s.status.relative_after = [13]
  s.jobs.waiting[0].relative_start_seconds = 20
  s.jobs.waiting[1].relative_start_seconds = 0
  assert.deepEqual(order(), [13, 15, 14, 17, 16])
  s.projected = [[17], [16], [15], [14]]
  assert.deepEqual(order(), [13, 17, 16, 15, 14])
})

test('a provider timeline connects starts only to jobs ending then, even if they started two groups ago', () => {
  const state = sample()
  state.status.mode = 'throughput'
  const base = state.jobs.waiting[0]
  state.jobs.running[0].estimated_end = 1600
  state.jobs.waiting = [
    { ...base, ticket: 14, estimated_start: 1500, estimated_end: 1560 },
    { ...base, ticket: 15, estimated_start: 1500, estimated_end: 1710 },
    { ...base, ticket: 16, estimated_start: 1560, estimated_end: 1710 },
    { ...base, ticket: 17, estimated_start: 1600, estimated_end: null },
    { ...base, ticket: 18, estimated_start: 1710, estimated_end: 1800 },
    { ...base, ticket: 19, estimated_start: null, estimated_end: null }
  ]
  state.projected = [[14, 15], [16], [17], [18], [19]]
  const display = grouped(state)
  assert.deepEqual(display.graph.edges.map(e => [e.from, e.to]), [[16, 14], [17, 13], [18, 15], [18, 16]])
  assert.deepEqual(display.jobs.waiting.map(j => j.waits_for), [[], [], [14], [13], [15, 16], []])
  assert.deepEqual(state.jobs.waiting[0].waits_for, [13])
  assert.equal(groupNumber(state, 16), 2)
})

test('the timeline and graph consume the same projected order and never mutate the provider graph', () => {
  const state = sample()
  assert.equal(grouped(state), state)
  const base = { ...state.jobs.waiting[0], estimate_seconds: 30 }
  state.jobs.running[0].estimate_seconds = 1100
  state.jobs.waiting = [base, { ...base, ticket: 15 }, { ...base, ticket: 16 }, { ...base, ticket: 17 }]
  state.projected = [[17], [14, 16], [15]]
  const view = grouped(state)
  assert.deepEqual(view.jobs.waiting.map(j => j.ticket), [17, 14, 16, 15])
  assert.deepEqual(view.graph.edges.map(e => [e.from, e.to]), [[17, 13], [14, 17], [16, 17], [15, 14], [15, 16]])
  assert.equal(groupNumber(state, 14), 2)
  assert.equal(groupNumber(state, 16), 2)
  assert.equal(groupNumber(state, 13), undefined)
  assert.deepEqual(forecast(state).rows.map(r => r.start), [0, 100, 130, 130, 160])
  assert.equal(forecast(state).seconds, 190)
  assert.deepEqual(state.jobs.waiting[0].waits_for, [13])
  assert.equal(state.graph.edges.length, 1)
  state.graph.cycles.push([13, 14, 13])
  assert.equal(grouped(state), state)
})

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { sample, signal } from '../queue.fixture.ts'
import { order } from './order.ts'

function waiting() {
  const snapshot = sample()
  snapshot.jobs.running[0].exclusive = true
  snapshot.jobs.waiting.push({ ...snapshot.jobs.waiting[0], ticket: 15 })
  snapshot.status.cpu = { logical: 16 }
  return snapshot
}

test('the adapter accepts a complete partition of live waiters and limits what leaves the source', async () => {
  const state = waiting()
  state.jobs.waiting[0].window = true
  state.jobs.waiting[1].manual = true
  const result = await order('local.py', state, signal, async (path, data) => {
    assert.equal(data.waiting[0].manual, undefined)
    assert.equal(data.waiting[1].manual, true)
    assert.equal(path, 'local.py')
    assert.equal(data.cores, 16)
    assert.equal(data.sample, 1500)
    assert.equal(data.waiting.length, 2)
    assert.ok(!JSON.stringify(data).includes('Batch 14'))
    return [[15], [14]]
  })
  assert.deepEqual(result.projected, [[15], [14]])
  assert.equal(state.projected, undefined)
  assert.deepEqual(result.graph, state.graph)
})

test('a configured legacy policy cannot replace an authoritative or project-scoped forecast', async () => {
  const state = waiting()
  state.status.mode = 'throughput'
  state.projected = [[15], [14]]
  const orderFromQueue = () => order('local.py', state, signal, async () => [[14, 15]])
  assert.equal(await orderFromQueue(), state)
  delete state.projected
  assert.equal(await orderFromQueue(), state)
  delete state.status.mode
  state.jobs.waiting[0].project_id = 'project'
  assert.equal(await orderFromQueue(), state)
})

test('incomplete or invalid forecasts, timeouts and blocked jobs leave the live graph alone', async () => {
  const state = waiting()
  for (const result of [false, null, [], [[15]], [[], [14, 15]], [[14], [14]], [[14, 11]], [42]]) {
    assert.equal(await order('local.py', state, signal, async () => result), state)
  }
  assert.equal(await order('local.py', state, signal, async () => { throw Error('timeout') }), state)
  assert.equal(await order(undefined, state, signal, assert.fail), state)
  state.status.paused = true
  assert.equal(await order('local.py', state, signal, assert.fail), state)
  state.status.paused = false
  state.jobs.waiting[0].parent = 13
  assert.equal(await order('local.py', state, signal, assert.fail), state)
  state.jobs.waiting[0].parent = null
  state.graph.cycles = [[13, 14, 13]]
  assert.equal(await order('local.py', state, signal, assert.fail), state)
  state.graph.cycles = []
  state.jobs.waiting[0].why = 'external'
  state.jobs.waiting[0].waits_for = []
  assert.equal(await order('local.py', state, signal, assert.fail), state)
})

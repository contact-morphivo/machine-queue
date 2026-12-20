import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { setLanguage } from '../messages.ts'
setLanguage('pl')
import { change, sample, signal } from '../queue.fixture.ts'
import { boundedJson, HttpQueue, invalid, ReadError, snapshot, stale, validChange } from './http.ts'

test('snapshot rejects incomplete payloads and drops redundant graph nodes', () => {
  const state = sample()
  assert.deepEqual(snapshot({ ...state, graph: Object.assign({}, state.graph, { nodes: [42] }) }), state)
  for (const key of ['status', 'graph', 'jobs', 'problems']) {
    assert.throws(() => snapshot({ ...state, [key]: null }))
  }
  state.jobs.waiting[0].label += ' [omq:ctx_0123456789ab:180]'
  assert.equal(snapshot(state).jobs.waiting[0].dispatchId, 'ctx_0123456789ab')
  assert.equal(snapshot(state).jobs.waiting[0].estimate_seconds, 180)
  state.jobs.waiting[0].ticket = 0
  assert.throws(() => snapshot(state))
})

test('every ticket number from a provider is a positive integer before it reaches a selector', () => {
  const bad = ['14"]', 0, 1.5, -2, null]
  for (const value of bad) {
    const problem = sample()
    problem.problems = [{ type: 'long_wait', tickets: [value as number] }]
    assert.throws(() => snapshot(problem), ReadError)
    const edge = sample()
    edge.graph.edges = [{ from: value as number, to: 13, kind: 'kolejności', reason: '' }]
    assert.throws(() => snapshot(edge), ReadError)
    const cycle = sample()
    cycle.graph.cycles = [[13, value as number]]
    assert.throws(() => snapshot(cycle), ReadError)
  }
  const untyped = sample()
  untyped.problems = [{ tickets: [14] } as never]
  assert.throws(() => snapshot(untyped), ReadError)
  const kindless = sample()
  kindless.graph.edges = [{ from: 14, to: 13 } as never]
  assert.throws(() => snapshot(kindless), ReadError)
})

test('a job field of the wrong type rejects the snapshot before it reaches linking or the panel', () => {
  const fields: [string, unknown][] = [['worktree', 7], ['branch', {}], ['pid', 'x'], ['alive', 'yes'], ['priority', 1.5],
    ['cores', -1], ['mem_gb', '4'], ['gpu_slots', true], ['exclusive', 1], ['dispatchId', 3], ['state', 9],
    ['waits_for', [0]], ['waits_for', ['13']]]
  for (const [field, value] of fields) {
    const state = sample()
    Object.assign(state.jobs.waiting[0], { [field]: value })
    assert.throws(() => snapshot(state), ReadError, field)
  }
  const state = sample()
  Object.assign(state.jobs.waiting[0], { worktree: null, branch: null, cores: null, priority: null, exclusive: null })
  assert.doesNotThrow(() => snapshot(state))
  const nulls = sample()
  nulls.jobs.running = [null as never]
  assert.throws(() => snapshot(nulls), ReadError)
})

test('a body above the byte limit is refused while streaming, a declared one before reading', async () => {
  assert.deepEqual(await boundedJson(Response.json({ ok: 1 }), 64), { ok: 1 })
  const big = JSON.stringify({ text: 'x'.repeat(100) })
  await assert.rejects(boundedJson(new Response(big), 64), /za duża/)
  const declared = new Response('{}', { headers: { 'Content-Length': '65' } })
  await assert.rejects(boundedJson(declared, 64), /za duża/)
  assert.equal(declared.bodyUsed, false)
  await assert.rejects(boundedJson(new Response('{"broken"'), 64), /Nieprawidłowa/)
  assert.equal(await boundedJson(new Response(null, { status: 200 }), 64).catch(() => 'empty'), 'empty')
  const queue = new HttpQueue('fixture.test', 9876, undefined, async () => new Response(big))
  await assert.doesNotReject(queue.read(signal).catch(error => assert.ok(error instanceof ReadError)))
})

test('invalid changes, running or replaced jobs never reach POST', async () => {
  const calls: string[] = []
  const queue = new HttpQueue('fixture.test', 9876, undefined, async (_, options) => {
    calls.push(options?.method ?? 'GET')
    return Response.json(sample())
  })
  for (const field of ['ticket', 'pid', 'priority', 'since', 'previous']) {
    const bad = { ...change, [field]: 0.1 }
    assert.equal(validChange(bad), false)
    assert.equal((await queue.priority(bad, signal)).ok, false)
  }
  assert.equal(validChange({ ...change, priority: change.previous }), false)
  assert.deepEqual(calls, [])
  assert.deepEqual(await queue.priority({ ...change, ticket: 13 }, signal), invalid(stale()))
  assert.deepEqual(calls, ['GET'])
})

test('preflight and one JSON write target the same host and handle all service replies', async () => {
  for (const [status, message] of [[204, ''], [409, stale()], [400, 'odrzucił'], [403, 'zezwala'], [503, '503']] as const) {
    let count = 0
    const queue = new HttpQueue('peer.test', 1234, undefined, async (url, options) => {
      count++
      assert.equal(options?.redirect, 'error')
      if (count === 1) {
        assert.equal(url, 'http://peer.test:1234/api/snapshot')
        return Response.json(sample())
      }
      assert.equal(url, 'http://peer.test:1234/api/priority')
      assert.equal(options?.method, 'POST')
      assert.deepEqual(options?.headers, { 'Content-Type': 'application/json' })
      assert.deepEqual(JSON.parse(String(options?.body)), { ticket: 14, priority: 8 })
      return new Response(null, { status })
    })
    const answer = await queue.priority(change, signal)
    assert.equal(count, 2)
    assert.equal(answer.ok, status === 204)
    if (!answer.ok) assert.ok(answer.message.includes(message))
  }
})

test('only connection refused starts an owned service, HTTP errors never do', async () => {
  const starts: number[] = []
  const service = { update() {}, start(port: number) { starts.push(port) } }
  for (const code of ['ETIMEDOUT', 'ECONNREFUSED']) {
    const queue = new HttpQueue('127.0.0.1', 4321, service, async () => { throw new Error('', { cause: { code } }) })
    await assert.rejects(queue.read(signal), /połączenia/)
  }
  const busy = new HttpQueue('127.0.0.1', 4321, service, async () => new Response(null, { status: 503 }))
  await assert.rejects(busy.read(signal), /503/)
  const slow = new HttpQueue('127.0.0.1', 4321, service, async () => { throw new DOMException('slow', 'TimeoutError') })
  await assert.rejects(slow.read(signal), /17 s/)
  const malformed = new HttpQueue('127.0.0.1', 4321, service, async () => Response.json({}))
  await assert.rejects(malformed.machines(signal), /listy/)
  assert.deepEqual(starts, [4321])
})

test('a standalone project never treats a free-form task label as an agent identity', async () => {
  const state = sample()
  state.status.instance = 'standalone'
  const item = state.jobs.waiting[0]
  item.label = 'A label [omq:ctx_0123456789ab:180]'
  assert.equal(snapshot(state).jobs.waiting[0].dispatchId, undefined)
  const queue = new HttpQueue('fixture.test',1234,undefined,async (_,opts) => {
    assert.equal(opts?.method,'POST')
    assert.deepEqual(JSON.parse(String(opts?.body)),{active:['ctx_one'],ended:[]})
    return new Response(null,{status:204})
  })
  assert.ok((await queue.inventory(['ctx_one'],[],signal)).ok)
})

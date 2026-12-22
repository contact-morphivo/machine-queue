import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { change, fakeCli, sample, signal } from '../queue.fixture.ts'
import type { Control } from '../protocol.ts'
import { HttpQueue, snapshot } from './http.ts'
import { MachineQueues } from './source.ts'
import { project } from './provider.fixture.ts'
import { command } from './control.ts'

const switchMode: Control = { action: 'mode', mode: 'shortest', previous: 'priority' }
test('the final write checks the host capabilities again and reads original and effective scores separately', () => {
  const s = sample()
  const change = { action: 'mode', previous: 'priority', mode: 'strict' } as const
  s.status.mode = 'priority'
  assert.equal(command(s, change), undefined)
  s.status.scheduling_modes = ['priority', 'strict']
  const job = s.jobs.waiting[0]
  Object.assign(job, { priority: -1, priority_bonus: 2, effective_priority: 1 })
  assert.deepEqual(command(snapshot(s), change), { previous: 'priority', mode: 'strict' })
  assert.equal(snapshot(s).jobs.waiting[0].priority, -1)
  assert.equal(snapshot(s).jobs.waiting[0].effective_priority, 1)
  s.status.mode = 'strict'
  assert.equal(command(snapshot(s), change), undefined)
  assert.deepEqual(command(s, { ...change, previous:'strict', mode:'priority' }), { previous:'strict', mode:'priority' })
  for (const modes of [['priority'], 'strict', ['strict', 3], null]) {
    assert.throws(() => snapshot({ ...s, status: { ...s.status, scheduling_modes: modes as never } }))
  }
  for (const invalid of [{ priority_bonus: -1 }, { effective_priority: 1.5 }, { effective_priority: undefined },
    { priority: null }, { effective_priority: 30 }, { priority_bonus: undefined }]) {
    const bad = structuredClone(s)
    Object.assign(bad.jobs.waiting[0], invalid)
    assert.throws(() => snapshot(bad))
  }
})
const remind: Control = { action: 'reminder', reminder_minutes: 7, previous: 10 }
const setTime: Control = { action: 'estimate', ticket: 13, pid: 441, estimate_seconds: 120, previous: null }
const previous = { cpu_percent: 5, ram_gb: 8 }
test('manual stop checks the destination again and emits a single narrow write', async () => {
  const state = observed()
  const job = state.jobs.running[0]
  const { ticket, pid, since } = job
  const posts: unknown[] = []
  const queue = new HttpQueue('fixture.test', 8000, undefined, async (url, init) => {
    if (!init?.body) return Response.json(state)
    posts.push([url, JSON.parse(String(init.body))])
    return new Response(null, { status: 204 })
  })
  const stop = { action: 'end-manual', ticket, pid, since } as const
  assert.equal(command(state, stop), undefined)
  Object.assign(job, { window: true, can_end_manual: 'yes' })
  assert.throws(() => snapshot(state))
  job.can_end_manual = true
  assert.equal(command(state, stop), undefined)
  Object.assign(job, { manual: 1 })
  assert.throws(() => snapshot(state))
  job.manual = true
  assert.deepEqual(command(state, stop), { ticket, pid, since })
  Object.assign(state.status, { instance: 'session' })
  job.version = 3
  const edit = { ...stop, instance: 'session', revision: 3, command: 'ignored', reason: 'ignored' }
  for (const changed of [{ ticket: 99 }, { pid: 1 }, { since: 2 }, { revision: 1 }, { instance: 'other' }]) {
    assert.equal((await queue.control({ ...edit, ...changed }, signal)).ok, false)
  }
  assert.equal((await queue.control(edit, signal)).ok, true)
  job.state = 'fencing'
  assert.equal((await queue.control(edit, signal)).ok, false)
  assert.deepEqual(posts, [['http://fixture.test:8000/api/end-manual', { ticket, pid, since, revision: 3 }]])
})
test('job descriptions are optional plain text on live and historical records', () => {
  const state = sample()
  const job = state.jobs.running[0]
  job.description = 'Compare two samples.'
  assert.equal(snapshot(state).jobs.running[0].description, job.description)
  Object.assign(job, { description: { html: 'unsafe' } })
  assert.throws(() => snapshot(state))
  delete job.description
  state.history = [{ id: 'one', label: 'work', ticket: 4, attempt: 2, class: 'test',
    ended_at: 1700, runtime_seconds: 10, wait_seconds: 2, outcome: 'succeeded', description: 'Check the build.' }]
  assert.equal(snapshot(state).history?.[0].description, state.history[0].description)
  state.history[0].description = ' '
  assert.throws(() => snapshot(state))
})
test('class names and prompts cannot declare a manual job', () => {
  const state = sample()
  const running = state.jobs.running[0]
  running.class = 'window'
  assert.equal(snapshot(state).jobs.running[0].window, undefined)
  running.window = false
  assert.equal(snapshot(state).jobs.running[0].window, false)
  delete running.window
  running.project_id = 'demo'
  assert.equal(snapshot(state).jobs.running[0].window, undefined)
  running.human_prompt = { en: 'Inspect the map' }
  assert.equal(snapshot(state).jobs.running[0].human_prompt?.en, 'Inspect the map')
  running.human_prompt.pl = ''
  assert.throws(() => snapshot(state))
})
const headroom = { cpu_percent: 25, ram_gb: 12 }
const keep: Control = { action: 'headroom', headroom, previous }
const turns = { exclusive_minutes: 15, shared_minutes: 20 }
const split: Control = { action: 'blocks', blocks: { exclusive_minutes: 5, shared_minutes: 30 }, previous: turns }
const answer = { action: 'review', id: 'check-1', decision: 'approve' }
test('a write requires fresh observations and valid optional details', () => {
  assert.equal(command(null, setTime), undefined)
  assert.equal(command(sample(), null as unknown as Control), undefined)
  const state = sample()
  state.status.long_exclusive = [{ dispatchId: 'ctx_0123456789ab', tickets: [2, 4] }]
  assert.ok(snapshot(state))
  state.status.long_exclusive[0].tickets = [-1]
  assert.throws(() => snapshot(state))
  delete state.status.long_exclusive
  state.jobs.running[0].competing_pids = [85]
  assert.ok(snapshot(state))
  Object.assign(state.jobs.running[0], { competing_pids: 'invalid' })
  assert.throws(() => snapshot(state))
})
function observed() {
  const state = sample()
  state.status.mode = 'priority'
  state.reviews = [{ id: 'check-1', dispatchId: 'ctx_0123456789ab', question: 'Does this look right?',
    requester: 'Drew', impact: 'Next task' }]
  return state
}

test('uncertainty edits require a capable host, unchanged values and a whitelisted payload', async () => {
  const state = observed()
  const previous = { percent: 20, minimum_seconds: 30 }
  const next = { percent: 10, minimum_seconds: 5 }
  const setting: Control = { action: 'uncertainty', uncertainty_defaults: next, previous }
  const time: Control = { ...setTime, uncertainty: '30%', previous_uncertainty: null }
  assert.equal(command(state, setting), undefined)
  assert.equal(command(state, time), undefined)
  Object.assign(state.status, { uncertainty_defaults: previous, uncertainty_author: 'Pat', uncertainty_at: 4 })
  assert.ok(snapshot(state))
  for (const extra of [{ uncertainty_defaults: { ...previous, percent: 120 } }, { uncertainty_author: 7 },
    { uncertainty_at: -1 }, { forecast_min_seconds: '2' }, { forecast_max_seconds: -2 }]) {
    assert.throws(() => snapshot({ ...state, status: Object.assign({}, state.status, extra) }))
  }
  assert.equal(command(state, { ...setting, previous: next }), undefined)
  assert.equal(command(state, { ...setting, previous: { ...previous, percent: -1 } }), undefined)
  assert.equal(command(state, { ...setting, uncertainty_defaults: { ...next, minimum_seconds: -1 } }), undefined)
  const posts: unknown[] = []
  const queue = new HttpQueue('fixture.test', 8000, undefined, async (url, init) => {
    if (!init?.body) return Response.json(state)
    posts.push([url, JSON.parse(String(init.body))])
    return new Response(null, { status: 204 })
  })
  const extra = { ...setting, uncertainty_defaults: { ...next, extra: 'ignored' } }
  for (const control of [extra, time]) assert.ok((await queue.control(control, signal)).ok)
  assert.deepEqual(posts, [['http://fixture.test:8000/api/uncertainty', { uncertainty_defaults: next, previous }],
    ['http://fixture.test:8000/api/estimate', { ticket: 13, estimate_seconds: 120, previous: null,
      uncertainty: '30%', previous_uncertainty: null }]])
  const job = state.jobs.running[0]
  Object.assign(job, { uncertainty: '40s', uncertainty_seconds: 40, estimate_min_seconds: 80, estimate_max_seconds: 160 })
  assert.ok(snapshot(state))
  assert.equal(command(state, time), undefined)
  assert.equal(command(state, { ...time, previous_uncertainty: '40s', uncertainty: '101%' }), undefined)
  assert.equal(command(state, { ...time, previous_uncertainty: '40s', estimate_seconds: null }), undefined)
  assert.ok(command(state, { ...time, previous_uncertainty: '40s', uncertainty: null }))
  Object.assign(job, { uncertainty: '5m' })
  assert.throws(() => snapshot(state))
  Object.assign(job, { uncertainty: null, uncertainty_seconds: -1 })
  assert.throws(() => snapshot(state))
})

test('the reminder interval is optional, bounded and compared with the current machine settings', () => {
  const state = observed()
  assert.equal(command(state, remind), undefined)
  Object.assign(state.status, { reminder_minutes: 10, reminder_at: 3900, reminder_author: 'Alex' })
  assert.ok(snapshot(state))
  assert.equal(command(state, { ...remind, previous: 5 }), undefined)
  for (const reminder_minutes of [0, -1, 0.1, 1441, NaN]) {
    assert.equal(command(state, { ...remind, reminder_minutes }), undefined)
    assert.throws(() => snapshot({ ...state, status: { ...state.status, reminder_minutes } }))
  }
  for (const bad of [{ reminder_at: -1 }, { reminder_author: [] }]) {
    assert.throws(() => snapshot({ ...state, status: Object.assign({}, state.status, bad) }))
  }
  Object.assign(state.status, { reminder_at: null, reminder_author: null })
  for (const reminder_minutes of [1, 1440]) {
    assert.deepEqual(command(snapshot(state), { ...remind, reminder_minutes }), { reminder_minutes, previous: 10 })
  }
  for (const bad of [{ timing_alert: 'unknown' }, { overdue_seconds: -1 }, { attempt_since: 'bad' }]) {
    const invalid = observed()
    Object.assign(invalid.jobs.running[0], bad)
    assert.throws(() => snapshot(invalid))
  }
})

test('typed conditional edits have one preflight and cannot send an arbitrary destination or path', async () => {
  const state = observed()
  Object.assign(state.status, { headroom: previous, queue_cores: 20, ram_floor_gb: 8, reminder_minutes: 10, blocks: turns })
  const writes: unknown[] = []
  const queue = new HttpQueue('fixture.test', 9000, undefined, async (url, opts) => {
    if (!opts?.body) return Response.json(state)
    writes.push([new URL(String(url)).pathname, JSON.parse(String(opts.body))])
    return new Response(null, { status: 204 })
  })
  for (const edit of [switchMode, setTime, remind, { ...keep, headroom: { ...headroom, command: 'ignored' } },
    { ...split, blocks: { ...split.blocks, command: 'ignored' } }]) {
    assert.ok((await queue.control(Object.assign({ command: 'ignored' }, edit), signal)).ok)
  }
  assert.ok((await queue.priority(change, signal)).ok)
  assert.deepEqual(writes, [
    ['/api/mode', { mode: 'shortest', previous: 'priority' }],
    ['/api/estimate', { ticket: 13, estimate_seconds: 120, previous: null }],
    ['/api/reminder', { reminder_minutes: 7, previous: 10 }],
    ['/api/headroom', { headroom, previous }],
    ['/api/blocks', { blocks: { exclusive_minutes: 5, shared_minutes: 30 }, previous: turns }],
    ['/api/priority', { ticket: 14, priority: 8, previous: -3 }]
  ])
  for (const edit of [{}, { ...switchMode, action: '../other' }, { ...switchMode, previous: 'throughput' },
    { ...switchMode, mode: 'other' }, answer,
    { ...setTime, previous: 12 }, { ...setTime, estimate_seconds: 0 }, { ...setTime, pid: 4 }]) {
    assert.equal((await queue.control(edit as Control, signal)).ok, false)
  }
  delete state.status.mode
  assert.equal((await queue.control(switchMode, signal)).ok, false)
  assert.equal(writes.length, 6)
})

test('only a current pair of whole CPU and memory allowances can change a host budget', () => {
  const state = observed()
  assert.equal(command(state, keep), undefined)
  Object.assign(state.status, { headroom: previous, queue_cores: 8, ram_floor_gb: 8 })
  for (const invalid of [null, {}, { ...headroom, cpu_percent: 101 }, { ...headroom, ram_gb: -1 },
    { ...headroom, ram_gb: 1000000 }, { ...headroom, cpu_percent: 0.1 }, { ...headroom, ram_gb: '2' }]) {
    assert.throws(() => snapshot({ ...state, status: { ...state.status, headroom: invalid } } as typeof state))
    assert.equal(command(state, { ...keep, headroom: invalid } as Control), undefined)
  }
  for (const old of [null, { ...previous, cpu_percent: 1 }, { ...previous, ram_gb: 4 }]) {
    assert.equal(command(state, { ...keep, previous: old } as Control), undefined)
  }
  for (const invalid of [{ queue_cores: -1 }, { ram_floor_gb: 1.5 }]) {
    assert.throws(() => snapshot({ ...state, status: { ...state.status, ...invalid } }))
  }
})

test('only the current pair of whole block minutes can change, and the reported block must be well formed', () => {
  const state = observed()
  assert.equal(command(state, split), undefined)
  Object.assign(state.status, { blocks: turns, blocks_author: 'panel', blocks_at: 100, block: { phase: 'shared', since: 90 } })
  assert.ok(snapshot(state))
  assert.deepEqual(command(state, split), { blocks: { exclusive_minutes: 5, shared_minutes: 30 }, previous: turns })
  for (const invalid of [null, { ...turns, shared_minutes: 0 }, { ...turns, exclusive_minutes: 1441 }]) {
    assert.equal(command(state, { ...split, blocks: invalid } as Control), undefined)
    assert.throws(() => snapshot({ ...state, status: { ...state.status, blocks: invalid } } as typeof state))
  }
  for (const old of [null, { ...turns, shared_minutes: 21 }]) {
    assert.equal(command(state, { ...split, previous: old } as Control), undefined)
  }
  for (const invalid of [{ blocks_author: '' }, { blocks_at: -1 }, { block: { phase: 'idle', since: 90 } }]) {
    assert.throws(() => snapshot({ ...state, status: { ...state.status, ...invalid } } as typeof state))
  }
})

test('source routes edits through the read transport without falling back after a stale response', async t => {
  const { config } = project(t)
  const requests: string[] = []
  const source = new MachineQueues(config, assert.fail, { run: fakeCli(), cpu: async s => s,
    request: async (url, opts) => {
      if (!opts?.body) return Response.json(observed())
      const target = new URL(String(url))
      requests.push(target.hostname + target.pathname)
      return new Response(null, { status: 409 })
    } })
  t.after(() => source.close())
  const [peer] = await source.read(true)
  assert.equal((await source.control({ machine: 'unknown', change: setTime }, signal)).ok, false)
  assert.equal((await source.control({ machine: peer.id, change: switchMode }, signal)).ok, false)
  // The peer is edited only through the local relay.
  assert.deepEqual(requests, ['127.0.0.1/api/peer/mode'])
})

test('preserves host order, declared type, history and reviews but ignores an invalid projection', () => {
  const state = observed()
  state.projected = [[14]]
  state.history = []
  Object.assign(state.jobs.running[0], { project_id: 'sample', profile: 'large',
    type_labels: { en: 'Preview' }, window: false, estimate_seconds: null, label: 'Job [omq:ctx_0123456789ab:40]' })
  const read = snapshot(state)
  const item = { id: 'zero', label: 'Job', ticket: 1, class: 'build', attempt: 1,
    ended_at: 1700, runtime_seconds: 20, wait_seconds: 40, outcome: 'succeeded' as const }
  assert.deepEqual(snapshot({ ...state, history: [item] }).history, [item])
  assert.throws(() => snapshot({ ...state, history: [{ ...item, display_name: ' ' }] }))
  assert.throws(() => snapshot({ ...state, status: { ...state.status, relative_after: [-1] } }))
  assert.equal(snapshot({ ...state, status: { ...state.status, relative_after: [4] } }).status.relative_after![0], 4)
  state.jobs.running[0].display_name = '  '
  assert.throws(() => snapshot(state))
  state.jobs.running[0].display_name = 'Prepare tiles'
  state.jobs.running[0].relative_start_seconds = 0
  assert.equal(snapshot(state).jobs.running[0].display_name, 'Prepare tiles')
  assert.deepEqual(read.projected, state.projected)
  assert.deepEqual(read.history, [])
  assert.deepEqual(read.reviews, state.reviews)
  assert.throws(() => snapshot({ ...state, reviews: [{ ...state.reviews![0], dispatchId: '' }] }))
  assert.equal(read.jobs.running[0].estimate_seconds, null)
  assert.equal(read.jobs.running[0].dispatchId, 'ctx_0123456789ab')
  assert.equal(snapshot({ ...state, projected: [[14], [14]] }).projected, undefined)
  assert.throws(() => snapshot({ ...state, history: [null] } as unknown as typeof state))
  assert.throws(() => snapshot({ ...state, reviews: [null] } as unknown as typeof state))
  assert.throws(() => snapshot({ ...state, history: [{ ...item, ticket: -1 }] }))
  assert.throws(() => snapshot({ ...state, jobs: { ...state.jobs, running: [{ ...state.jobs.running[0], project_id: '' }] } }))
})

test('scoped HTTP edits carry the initial revision, never retry writes and handle unstarted PIDs', async () => {
  const state = sample()
  Object.assign(state.status,{machine:'machine',instance:'instance',revision:3,mode:'priority'})
  Object.assign(state.jobs.waiting[0],{version:6,pid:0})
  state.graph.edges[0].kind = 'logical'
  assert.equal(snapshot(state).graph.edges[0].kind, 'logiczna')
  const requests: object[] = []
  const source = new HttpQueue('fixture.test', 9876, undefined, async (_, options) => {
    if (!options?.body) return Response.json(state)
    requests.push(JSON.parse(String(options.body)))
    return new Response(null,{status:204})
  })
  assert.ok(!(await source.control(switchMode,signal)).ok)
  assert.ok(!(await source.control({...switchMode, instance:'instance',revision:2},signal)).ok)
  assert.ok((await source.control({...switchMode, instance:'instance',revision:3},signal)).ok)
  assert.ok((await source.priority({...change, pid:0, instance:'instance',revision:6},signal)).ok)
  assert.deepEqual(requests,[{mode:'shortest',previous:'priority',revision:3},
    {ticket:14,previous:-3,priority:8,revision:6}])
  assert.ok(!command(state, {action:'estimate',ticket:14,pid:0,previous:null,estimate_seconds:42}))
  assert.deepEqual(command(state,{action:'estimate',ticket:14,pid:0,instance:'instance',revision:6,
    previous:null,estimate_seconds:42}),{ticket:14,previous:null,estimate_seconds:42,revision:6})
})

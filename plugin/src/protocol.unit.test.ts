import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { t } from './messages.ts'
import { clockTime, connected, disconnected, retain, sameWaitingJob, sameHeadroom, validHeadroom, validPriority } from './protocol.ts'
import { sameBlocks, validBlock, validBlocks } from './protocol.ts'
import { change, machine, sample } from './queue.fixture.ts'
import { manualTarget, splitProblems, visibleProblems, validIntervalMinutes } from './protocol.ts'
import { validMargin, sameMargin, validUncertainty, supportsMode } from './protocol.ts'

test('only an advertised mode can extend or narrow the original three choices', () => {
  const { status } = sample()
  assert.ok(supportsMode(status, 'priority'))
  assert.ok(supportsMode(status, 'throughput'))
  assert.ok(!supportsMode(status, 'strict'))
  status.scheduling_modes = ['priority', 'strict', 'future-extension']
  assert.ok(supportsMode(status, 'strict'))
  assert.ok(!supportsMode(status, 'shortest'))
  assert.ok(!supportsMode(status, 'future-extension' as never))
})

test('whole percentages and absolute seconds have different upper bounds and allow explicit zero', () => {
  for (const spec of [null, '0%', '100%', '999999999s', '0s', '30%']) assert.ok(validUncertainty(spec))
  for (const spec of ['101%', '1000000000s', '5', '-3%', '00s', '30 %', '3s\n', '']) assert.ok(!validUncertainty(spec))
  const base = { percent: 0, minimum_seconds: 0 }
  assert.ok(validMargin(base))
  assert.ok(!validMargin(undefined))
  for (const field of [{ percent: -1 }, { percent: 1.2 }, { percent: 101 }, { minimum_seconds: 0.1 },
    { minimum_seconds: -1 }, { minimum_seconds: 1e9 }]) {
    assert.ok(!validMargin({ ...base, ...field }))
    assert.ok(!sameMargin(base, { ...base, ...field }))
  }
  assert.ok(sameMargin(base, { ...base }))
})

test('waiting warnings share one local threshold and freeze at the host sample without changing source alerts', () => {
  const m = machine()
  const s = m.snapshot!
  const waiting = s.jobs.waiting[0]
  const orphan = { type: 'orphan', tickets: [15] }
  const error = { type: 'dead_pid', tickets: [16] }
  s.problems.push(orphan, error)
  const raw = structuredClone(s.problems)
  s.status.sampled_at = waiting.since + 1200
  assert.deepEqual(visibleProblems(m), [orphan, error])
  s.status.sampled_at++
  const long = { type: 'long_wait', tickets: [14], waitMinutes: 20 }
  assert.deepEqual(visibleProblems(m), [orphan, error, long])
  assert.match(splitProblems(visibleProblems(m)).warningLabel, /2.*20 min$/)
  assert.deepEqual(s.problems, raw)
  m.error = 'Offline'
  assert.deepEqual(visibleProblems(m), [orphan, error, long])
  m.waitWarning = { enabled: false, minutes: 5 }
  assert.deepEqual(visibleProblems(m), [orphan, error])
  m.snapshot = null
  assert.deepEqual(visibleProblems(m), [])
})

test('a shorter wait threshold works without a provider alert and excludes missing or started processes', () => {
  const m = machine()
  const s = m.snapshot!
  s.problems = []
  m.waitWarning = { enabled: true, minutes: 2 }
  const job = s.jobs.waiting[0]
  job.since = s.status.sampled_at - 121
  s.jobs.waiting.push({ ...job, ticket: 15, alive: false }, { ...job, ticket: 16, state: 'granted' },
    { ...job, ticket: 17, since: 0 }, { ...job, ticket: 18, since: s.status.sampled_at + 1 })
  assert.deepEqual(visibleProblems(m), [{ type: 'long_wait', tickets: [14], waitMinutes: 2 }])
  s.jobs.running.push(s.jobs.waiting.shift()!)
  assert.deepEqual(visibleProblems(m), [])
  for (const n of [1, 20, 1440]) assert.ok(validIntervalMinutes(n))
  for (const n of [0, -1, 1.5, 1441, NaN]) assert.ok(!validIntervalMinutes(n))
})

test('ending a manual job requires a live reservation and an explicit provider grant', () => {
  const state = sample()
  const job = state.jobs.running[0]
  job.window = true
  assert.equal(manualTarget(state, job.ticket), undefined)
  job.can_end_manual = true
  assert.equal(manualTarget(state, job.ticket), undefined)
  job.manual = true
  assert.equal(manualTarget(state, job.ticket), job)
  const manual = { ...job, window: false, human_prompt: { en: 'Review the print' } }
  state.jobs.running = [manual]
  assert.equal(manualTarget(state, job.ticket), manual)
  for (const invalid of [{ alive: false }, { can_end_manual: false }, { manual: false }, { pid: 0 },
    { state: 'fencing' }, { state: 'granted' }, { retry_state: 'waiting' }, { since: -1 }, { since: 0.1 }]) {
    state.jobs.running = [Object.assign({}, job, invalid)]
    assert.equal(manualTarget(state, job.ticket), undefined)
  }
  Object.assign(state.jobs.waiting[0], { manual: true, can_end_manual: true })
  assert.equal(manualTarget(state, state.jobs.waiting[0].ticket), undefined)
})

test('long waits are warnings and actual dependency failures remain errors', () => {
  const problems = ['long_wait', 'cycle', 'dead_pid', 'dead_wait'].map(type => ({ type, tickets: [1] }))
  const split = splitProblems(problems)
  assert.deepEqual(split.warnings, problems.slice(0, 1))
  assert.deepEqual(split.errors, problems.slice(1))
  assert.match(split.summary, /3.*1/)
  assert.equal(splitProblems().summary, '')
})

test('three consecutive errors on the same host raise an alert, a single success resets it', () => {
  const local = machine('local')
  const peer = machine()
  const failed = { ...peer, snapshot: null, error: 'HTTP 403' }
  let state = [peer, local]
  for (const n of [1, 2, 3]) {
    const next = retain(state, [failed, local])
    assert.equal(next[0].snapshot, peer.snapshot)
    assert.equal(next[0].error, t('lastState', 'HTTP 403', clockTime(peer.snapshot!.status.sampled_at)))
    assert.equal(connected(next[0]), false)
    assert.equal(disconnected(next[0]), n === 3)
    assert.equal(connected(next[1]), true)
    assert.equal(retain(state, next)[0].failures, n)
    state = next
  }
  state = retain(state, [peer, local])
  assert.equal(connected(state[0]), true)
  assert.equal(disconnected(retain(state, [failed])[0]), false)
})

test('accepts signed integer priorities in the provider range', () => {
  for (const n of [-999999999, 0, 999999999]) assert.equal(validPriority(n), true)
  for (const n of [-1000000000, 1000000000, 1.1, NaN]) assert.equal(validPriority(n), false)
})

test('a headroom edit compares both whole values within the service limits', () => {
  const none = { cpu_percent: 0, ram_gb: 0 }
  assert.ok(validHeadroom(none))
  assert.ok(validHeadroom({ cpu_percent: 100, ram_gb: 999999 }))
  assert.ok(!validHeadroom({ cpu_percent: -1, ram_gb: 1 }))
  assert.ok(!validHeadroom({ cpu_percent: 0, ram_gb: 0.1 }))
  assert.ok(!validHeadroom())
  assert.ok(sameHeadroom(none, { ...none }))
  assert.ok(!sameHeadroom(none, { ...none, cpu_percent: 1 }))
  assert.ok(!sameHeadroom(none, { ...none, ram_gb: 1 }))
})

test('work block durations are whole minutes up to one day and the current block names its group', () => {
  const blocks = { exclusive_minutes: 15, shared_minutes: 20 }
  assert.ok(validBlocks(blocks))
  assert.ok(validBlocks({ exclusive_minutes: 1, shared_minutes: 1440 }))
  for (const bad of [undefined, { ...blocks, shared_minutes: 0 }, { ...blocks, exclusive_minutes: 1441 }, { ...blocks, shared_minutes: 1.5 }]) {
    assert.ok(!validBlocks(bad))
  }
  assert.ok(sameBlocks(blocks, { ...blocks }))
  assert.ok(!sameBlocks(blocks, { ...blocks, exclusive_minutes: 1 }))
  assert.ok(!sameBlocks(blocks, { ...blocks, shared_minutes: 1 }))
  for (const ok of [undefined, null, { phase: 'shared', since: 1 }, { phase: 'exclusive', since: 1700000000 }] as const) {
    assert.ok(validBlock(ok))
  }
  for (const bad of [{ phase: 'other', since: 1 }, { phase: 'shared', since: 0 }, { phase: 'shared', since: 1.5 }]) {
    assert.ok(!validBlock(bad as never))
  }
})

test('a ticket is editable only while the same job waits with the original priority', () => {
  const snapshot = sample()
  assert.equal(sameWaitingJob(snapshot, change), true)
  assert.equal(sameWaitingJob(null, change), false)
  for (const field of ['pid', 'since', 'ticket', 'previous']) {
    assert.equal(sameWaitingJob(snapshot, { ...change, [field]: 999 }), false)
  }
  snapshot.jobs.waiting[0].alive = false
  assert.equal(sameWaitingJob(snapshot, change), false)
})

test('an empty first read gets a connection message without borrowing another machine’s tickets', () => {
  const [first] = retain([machine('other')], [{ ...machine('peer'), snapshot: null }])
  assert.ok(first.error)
  assert.equal(first.snapshot, null)
  assert.equal(first.failures, 1)
  assert.equal(connected(first), false)
  assert.equal(disconnected(first), false)
})

import { stamp, current } from './protocol.ts'
test('a new daemon or a revised ticket invalidates frozen editor state even for an identical value', () => {
  const state = sample()
  const item = state.jobs.waiting[0]
  assert.deepEqual(stamp(state), {})
  assert.ok(current(state, {}))
  Object.assign(state.status, { instance: 'first', revision: 3 })
  Object.assign(item, { version: 5, pid: 0 })
  const before = stamp(state, item)
  assert.deepEqual(before, { instance: 'first', revision: 5 })
  assert.ok(current(state, before, item))
  assert.ok(sameWaitingJob(state, { ...change, ...before, pid: 0 }))
  assert.ok(!current(state, {}))
  assert.ok(!current(state, stamp(state), item))
  assert.ok(!current(state, before, { ...item, version: 6 }))
  state.status.instance = 'second'
  assert.ok(!current(state, before, item))
  assert.ok(!current(sample(), before))
  assert.ok(!sameWaitingJob(state, { ...change, ...before, pid: 0 }))
})

test('a lost worker is advisory and does not imply a failed command', () => {
  const orphan = {type:'orphan',tickets:[9]}
  assert.deepEqual(splitProblems([orphan]).warnings,[orphan])
  assert.equal(splitProblems([orphan]).errors.length,0)
})

test('a clock time is the local hour and minute of a sample', () => {
  const at = new Date(2026, 11, 23, 7, 5).getTime() / 1000
  assert.equal(clockTime(at), '07:05')
})

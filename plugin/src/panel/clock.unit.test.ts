import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { sampleClock } from './clock.ts'
import { machine } from '../queue.fixture.ts'

test('ticks from the provider clock, ignores duplicate polls, adjusts on new data and freezes offline', () => {
  let monotonic = 128
  const clock = sampleClock(() => monotonic)
  const host = machine()
  assert.equal(clock(host), 1500)
  monotonic += 2100
  assert.equal(clock(host), 1502)
  monotonic += 950
  assert.equal(clock(host), 1503)
  host.snapshot!.status.sampled_at += 4
  assert.equal(clock(host), 1504)
  monotonic += 3020
  assert.equal(clock(host), 1507)
  assert.equal(clock({ ...host, error: '403' }), 1504)
  monotonic += 5000
  assert.equal(clock({ ...host, error: '403' }), 1504)
  host.snapshot!.status.sampled_at = 110
  assert.equal(clock(host), 110)
  assert.equal(clock(machine('local')), 1500)
  assert.equal(clock({ ...host, snapshot: null }), undefined)
})

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { history, httpStatus, limits, loopback, minute, percent, poll, second, stageLimit, timeout } from './constants.ts'

test('timeout and polling units, bounded histories and endpoints stay compatible', () => {
  assert.equal(second, 1000)
  assert.equal(minute, 60 * second)
  assert.equal(percent, 100)
  assert.equal(limits.maxPort, 65535)
  assert.equal(poll.panel, 5000)
  assert.equal(poll.background, 30000)
  assert.ok(poll.background <= poll.inventory)
  assert.ok(timeout.http > 15 * second)
  assert.ok(timeout.remoteRead > timeout.http)
  assert.ok(timeout.remoteWrite > timeout.post + timeout.http)
  assert.ok(timeout.panel > timeout.remoteWrite)
  assert.ok(history.minimum > 1 && history.minimum <= history.keep)
  assert.ok(stageLimit > 0)
  assert.equal(loopback, '127.0.0.1')
  assert.equal(httpStatus.changed, 204)
})

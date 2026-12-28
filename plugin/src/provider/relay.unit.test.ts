import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { setLanguage } from '../messages.ts'
import { refused } from './relay.ts'

setLanguage('pl')
const reply = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers })

test('a silent peer says since when it has not answered', () => {
  const silent = (status: number, since: string) => refused(reply(status, { 'X-Queue-Offline-Since': since }))
  assert.match(silent(503, String(Date.UTC(2026, 2, 3, 12) / 1000)), /^Nie odpowiada od .*3 mar.*\d\d:\d\d$/)
  for (const since of ['yesterday', '0', '-5', '1.5']) assert.equal(silent(503, since), 'HTTP 503')
  assert.equal(silent(500, '1772539200'), 'HTTP 500')
  assert.equal(refused(reply(503)), 'HTTP 503')
})

test('a relayed reply counts only from the machine whose certificate was checked', () => {
  const peer = { address: 'FD00::7', refusal: 'another machine' }
  const known = { 'X-Queue-Peer-Addresses': '192.0.2.4, fd00::7' }
  assert.equal(refused(reply(200, known), peer), '')
  assert.equal(refused(reply(500, known), peer), 'HTTP 500')
  assert.equal(refused(reply(200, { 'X-Queue-Peer-Addresses': '192.0.2.4' }), peer), 'another machine')
  assert.equal(refused(reply(200), peer), 'another machine')
  assert.equal(refused(reply(200)), '')
})

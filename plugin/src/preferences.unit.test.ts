import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { preferences, preferenceKey } from './preferences.ts'

test('upgrading keeps old preferences, the first save switches all keys together', () => {
  const defaults = { priorityLevels: '', localPort: 0, peerPort: 0, waitWarning: { enabled: true, minutes: 20 } }
  assert.deepEqual(preferences({}), defaults)
  const saved = { ...defaults, priorityLevels: '0=Standard', localPort: 8820 }
  assert.deepEqual(preferences({ ...saved, estimatedMinutes: 'Build=2' }), saved)
  assert.deepEqual(preferences({ [preferenceKey]: { ...saved, estimatedMinutes: 'Run=1' } }), saved)
  assert.deepEqual(preferences(saved), saved)
  assert.deepEqual(preferences({ ...saved, [preferenceKey]: defaults, language: 'pl' }), defaults)
  for (const bad of [false, null, 'x', []]) assert.deepEqual(preferences({ ...saved, [preferenceKey]: bad }), saved)
})

test('saved wait warnings retain their own threshold while older or malformed preferences use the default', () => {
  const waitWarning = { enabled: false, minutes: 75 }
  assert.deepEqual(preferences({ [preferenceKey]: { waitWarning } }).waitWarning, waitWarning)
  for (const bad of [false, null, {}, { enabled: true, minutes: '15' }, { enabled: 'off', minutes: 15 }]) {
    assert.deepEqual(preferences({ waitWarning: bad }).waitWarning, { enabled: true, minutes: 20 })
  }
})

test('the shared reminder intent survives reload and rejects invalid stored values', () => {
  const reminder = { minutes: 12, at: 2000 }
  assert.deepEqual(preferences({ [preferenceKey]: { reminder } }).reminder, reminder)
  for (const minutes of ['12', -1, 0, 1441]) assert.equal(preferences({ reminder: { ...reminder, minutes } }).reminder, undefined)
  assert.equal(preferences({ reminder: { minutes: 5 } }).reminder, undefined)
})

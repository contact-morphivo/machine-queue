import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { machine } from './queue.fixture.ts'
import type { Update, QueueSource } from './protocol.ts'
import { synchronizer } from './reminders.ts'

const goal = { minutes: 7, at: 10000 }
function provider(control: QueueSource['control']): QueueSource {
  return { read: async () => [], priority: async () => assert.fail(), close() {}, control }
}

test('reconnect sends the shared value once with a fresh host revision and never changes matching queues', async () => {
  const requests: Update[] = []
  const sync = synchronizer(provider(async req => { requests.push(req); return { ok: true } }))
  const rows = [machine(), machine(), machine()]
  rows.forEach((m, i) => { m.id = String(i); Object.assign(m.snapshot!.status, { mode: 'priority', reminder_minutes: 10 }) })
  rows[1].error = 'offline'
  rows[2].snapshot!.status.reminder_minutes = goal.minutes
  await sync(rows)
  assert.equal(requests.length, 0)
  await sync(rows, goal)
  assert.equal(requests.length, 1)
  delete rows[1].error
  Object.assign(rows[1].snapshot!.status, { instance: 'new', revision: 3, reminder_minutes: 15 })
  await sync(rows, goal)
  await sync(rows, goal)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], { machine: '1', change: { action: 'reminder', reminder_minutes: 7,
    previous: 15, instance: 'new', revision: 3 } })
})

test('different clocks cannot cause a newer remote interval to be overwritten', async () => {
  const writes: Update[] = []
  const sync = synchronizer(provider(async req => { writes.push(req); return { ok: true } }), () => goal.at + 5000)
  const fast = machine('fast')
  const slow = machine('slow')
  Object.assign(fast.snapshot!.status, { mode: 'priority', reminder_minutes: 10, sampled_at: 300, reminder_at: 270 })
  Object.assign(slow.snapshot!.status, { mode: 'priority', reminder_minutes: 10, sampled_at: 6, reminder_at: 4 })
  await sync([fast, slow], goal)
  assert.deepEqual(writes.map(r => r.machine), ['fast'])
  assert.ok(slow.reminderConflict)
})

test('newer edits, rejected and uncertain writes are left for explicit review', async () => {
  let calls = 0
  const sync = synchronizer(provider(async () => {
    if (++calls === 1) throw Error()
    return { ok: false, message: 'Conflict' }
  }), () => 22000)
  const host = machine()
  await sync([host], goal)
  Object.assign(host.snapshot!.status, { mode: 'priority', reminder_minutes: 10, sampled_at: 22, reminder_at: 20 })
  await sync([host], goal)
  assert.ok(host.reminderConflict)
  assert.equal(calls, 0)
  for (const at of [21000, 22000]) {
    const row = { ...host, reminderConflict: false }
    await sync([row], { ...goal, at })
    assert.ok(row.reminderConflict)
    await sync([row], { ...goal, at })
  }
  assert.equal(calls, 2)
})

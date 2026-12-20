import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { connect } from './worker.ts'
import { desktop } from './notifications.fixture.ts'
import { fakeCli, machine } from './queue.fixture.ts'

test('background discovery alerts on an unselected paired machine without opening any panel or workspace', async t => {
  const desk = desktop()
  const remote = machine()
  remote.snapshot!.jobs.running[0].window = true
  const calls: string[][] = []
  t.after(connect(desk.api, {
    read: async () => [machine('local'), remote],
    priority: async () => ({ ok: true }),
    close() {}
  }, fakeCli({ calls })))
  await desk.ready
  assert.equal(desk.messages[0].title, 'Windows · Run 13')
  assert.deepEqual(calls, [])
  assert.deepEqual(desk.opened, [])
})

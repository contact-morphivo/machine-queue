import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { order } from './order.ts'
import { change, fakeCli, sample, signal } from '../queue.fixture.ts'
import { project } from './provider.fixture.ts'
import { MachineQueues } from './source.ts'

test('an approved development peer serves reads and writes over Orca without a direct HTTP port', async t => {
  const calls: string[][] = []
  const { config } = project(t)
  const urls: string[] = []
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state,
    run: fakeCli({ bridge: true, calls }),
    request: async url => { urls.push(String(url)); return Response.json(sample()) }
  })
  t.after(() => queues.close())
  const [peer, local] = await queues.read(false)
  assert.deepEqual(peer.snapshot, sample())
  assert.deepEqual(local.snapshot, sample())
  assert.equal(urls.length, 1)
  assert.equal((await queues.priority({ ...change, machine: peer.id }, signal)).ok, true)
  const bridge = calls.filter(args => args[1] === 'dev')
  assert.equal(bridge.length, 2)
  assert.ok(bridge[0].includes('queue.local'))
  assert.ok(bridge[1].includes('queue.localPriority'))
  assert.deepEqual(JSON.parse(bridge[1].at(-1)!), change)
  assert.equal(urls.length, 1)
})

test('the local adapter loads only its selected policy and ignores failed or contaminated output', async t => {
  const { dir } = project(t)
  const file = join(dir, 'sample policy.py')
  const s = sample()
  s.jobs.waiting.push({ ...s.jobs.waiting[0], ticket: 15 })
  s.status.cpu = { logical: 16 }
  const policy = 'from types import SimpleNamespace as Job\ndef decision(*args): return "-", ""\n'
  writeFileSync(file, policy)
  assert.deepEqual((await order(file, s, signal)).projected, [[14, 15]])
  writeFileSync(file, policy + 'print("unrelated log")\n')
  assert.equal(await order(file, s, signal), s)
  writeFileSync(file, 'raise ValueError("unavailable")\n')
  assert.equal(await order(file, s, signal), s)
})

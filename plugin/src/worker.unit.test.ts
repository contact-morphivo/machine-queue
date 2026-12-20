import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import activate, { badge, connect, deactivate } from './worker.ts'
import { mockOrca } from './worker.fixture.ts'
import { change, fakeCli, machine, sample } from './queue.fixture.ts'
import { MachineQueues } from './provider/source.ts'
import { project } from './provider/provider.fixture.ts'
import type { Cli } from './orca.ts'

test('the status bar reports visible problems and distinguishes offline from zero', () => {
  const peer = machine()
  peer.snapshot!.jobs.waiting[0].since = 250
  const local = machine('local')
  local.snapshot!.problems = [{ type: 'cycle', tickets: [1, 2, 1] }, { type: 'dead_pid', tickets: [3] }]
  assert.equal(badge([peer, local]).text, '⊗ 2  △ 1')
  assert.equal(badge([peer, local]).tone, 'danger')
  assert.match(badge([peer, local]).tooltip, /Windows.*1.*Mac.*2/)
  assert.equal(badge([peer]).tone, 'warning')
  assert.equal(badge([peer]).text, '1')
  assert.equal(badge([local]).text, '2')
  assert.equal(badge([local]).tone, 'danger')
  peer.snapshot = null
  assert.equal(badge([peer]).text, '?')
  assert.equal(badge([{ ...peer, failures: 1 }]).text, '…')
  assert.equal(badge([]).tone, 'warning')
  local.snapshot!.problems = []
  assert.equal(badge([local]).text, '0')
  assert.equal(badge([peer, local]).tone, 'warning')
  assert.equal(badge([{ ...peer, failures: 2 }, local]).tone, 'neutral')
  assert.equal(badge([{ ...peer, failures: 3 }, local]).tone, 'warning')
})

test('headless hosts can read a localized queue even if the desktop status bar is unavailable', async t => {
  const orca = mockOrca()
  orca.api.host.call = async () => { throw Error('Headless') }
  const host = machine('local')
  t.after(connect(orca.api, {
    async read() { return [host] },
    async priority() { return { ok: true } },
    close() {}
  }, fakeCli()))
  assert.equal((await orca.read('pl'))[0].id, host.id)
  assert.deepEqual(orca.badges, [])
  assert.equal((await orca.read('en'))[0].id, host.id)
})

test('a provider outage cannot turn cached durations into a current agent answer', async t => {
  const orca = mockOrca()
  const host = machine('local')
  host.snapshot!.history = [15, 20, 40].map(n => ({
    id: String(n), label: 'Job', class: 'build', outcome: 'succeeded', attempt: 1,
    ticket: n, ended_at: n, runtime_seconds: n, wait_seconds: 0
  }))
  t.after(connect(orca.api, {
    async read() { return [host] },
    async priority() { return { ok: true } },
    close() {}
  }, fakeCli()))
  assert.equal((await orca.suggest({ class: 'build' }))?.seconds, 20)
  host.snapshot = null
  assert.equal(await orca.suggest({ class: 'build' }), null)
})

test('coalesces reads, suppresses duplicate updates, reports errors and never retries a write', async t => {
  const orca = mockOrca()
  const peer = machine()
  peer.snapshot!.jobs.waiting[0].since = 250
  let reads = 0
  let writes = 0
  let fail = false
  let stopped = false
  const stop = connect(orca.api, {
    async read() { reads++; if (fail) throw new Error('test failure'); return [peer] },
    async priority() { writes++; throw new Error('no reply') },
    close() { stopped = true }
  }, fakeCli())
  t.after(stop)
  await Promise.all([orca.read(), orca.read()])
  assert.equal(reads, 1)
  await orca.read()
  assert.equal(orca.badges.length, 1)
  assert.equal(await orca.suggest({ machine: 'peer', class: 'other' }), null)
  assert.equal(await orca.suggest({ class: 'other' }), null)
  assert.equal((await orca.control({ machine: 'peer', change: { action: 'mode', mode: 'priority', previous: 'shortest' } })).ok, false)
  assert.equal((await orca.priority({ ...change, machine: 'peer' })).ok, false)
  assert.equal(writes, 0)
  assert.equal((await orca.priority({ ...change, priority: 1, machine: 'peer' })).ok, false)
  assert.equal(writes, 1)
  fail = true
  await assert.rejects(orca.read(), /test failure/)
  assert.equal(orca.badges.at(-1)?.text, '1')
  await assert.rejects(orca.read(), /test failure/)
  await assert.rejects(orca.read(), /test failure/)
  assert.equal(orca.badges.at(-1)?.text, '?')
  stop()
  assert.ok(stopped)
})

test('a refresh asked during a plain read gets a read with a fresh scan, not the plain one', async t => {
  const orca = mockOrca()
  const peer = machine()
  const asked: boolean[] = []
  let release = () => {}
  const stop = connect(orca.api, {
    async read(refresh: boolean) {
      asked.push(refresh)
      if (asked.length === 1) await new Promise<void>(done => { release = done })
      return [peer]
    },
    async priority() { return { ok: true } },
    close() {}
  }, fakeCli())
  t.after(stop)
  const plain = orca.read()
  const fresh = [orca.read(undefined, true), orca.read(undefined, true)]
  release()
  await Promise.all([plain, ...fresh])
  assert.deepEqual(asked, [false, true])
})

test('a session report can bind a waiting job to a known dispatch without guessing names', async t => {
  const host = machine()
  const orca = mockOrca()
  const worker = host.workers[0]
  worker.dispatchId = 'ctx_0123456789ab'
  const stop = connect(orca.api, {
    async read() { return [host] },
    async priority() { return { ok: true } },
    close() {}
  }, fakeCli())
  t.after(stop)
  const report = { machine: host.id, ticket: 14, pid: 1712, dispatchId: worker.dispatchId }
  assert.equal((await orca.progress({ ...report, dispatchId: 'ctx_aaaaaaaaaaaa' })).ok, false)
  assert.equal((await orca.progress({ ...report, pid: 2 })).ok, false)
  host.worktrees[14] = '/different'
  assert.equal((await orca.progress(report)).ok, false)
  host.worktrees = {}
  assert.ok((await orca.progress(report)).ok)
  assert.equal((await orca.read())[0].snapshot!.jobs.waiting[0].dispatchId, worker.dispatchId)
})

test('activation applies Orca settings and exposes only the intended local and aggregate routes', async t => {
  const { config } = project(t)
  const orca = mockOrca()
  const urls: string[] = []
  const launched: string[][] = []
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state,
    run: fakeCli(), request: async (url, options) => {
      urls.push(String(url))
      return options?.method === 'POST' ? new Response(null, { status: 204 }) : Response.json(sample())
    }
  })
  t.after(deactivate)
  await activate(orca.api, queues, (async (args: string[]) => { launched.push(args) }) as Cli)
  await orca.read()
  const before = urls.length
  assert.deepEqual((await orca.priorities()).map(p => p.value), [-1, 0, 1])
  await orca.api.settings.set('priorityLevels', '4=Planned,8=Prompt')
  assert.deepEqual(await orca.priorities(), [{ value: 4, name: 'Planned' }, { value: 8, name: 'Prompt' }])
  await orca.api.settings.set('priorityLevels', '4=Slow,4=Fast')
  assert.deepEqual(await orca.priorities(), [])
  assert.equal(urls.length, before)
  await orca.open()
  assert.equal(launched[0][1], 'open')
  orca.ports.localPort = 2345
  await orca.changed()
  assert.deepEqual(await orca.local(), sample())
  assert.equal((await orca.localPriority(change)).ok, true)
  assert.equal(urls.at(-1), 'http://127.0.0.1:2345/api/priority')
  const mode = { action: 'mode', mode: 'priority', previous: 'shortest' } as const
  assert.equal((await orca.localControl(mode)).ok, false)
  assert.equal((await orca.control({ machine: 'local', change: mode })).ok, false)
  deactivate()
  assert.equal(orca.changed(), undefined)
})

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import activate, { connect, deactivate } from './worker.ts'
import { mockOrca } from './worker.fixture.ts'
import { fakeCli, machine, sample, worker } from './queue.fixture.ts'
import type { Cli } from './orca.ts'
import { machineView } from './panel/view.ts'
import { panelDOM } from './panel/dom.fixture.ts'
import { MachineQueues } from './provider/source.ts'
import { project } from './provider/provider.fixture.ts'
import { preferenceKey } from './preferences.ts'
import { panel } from './panel/panel.ts'

test('a local threshold change updates both hosts, rows and status while retaining the raw provider diagnostics', async ctx => {
  const { config } = project(ctx)
  const desktop = mockOrca()
  const { doc, get } = panelDOM(ctx)
  const source = new MachineQueues(config, assert.fail, {
    cpu: async state => state, run: fakeCli(), request: async (_, options) => {
      assert.equal(options?.method, undefined)
      return Response.json(sample())
    }
  })
  ctx.after(deactivate)
  await activate(desktop.api, source, fakeCli())
  const update = panel(doc, () => desktop.read('en'), () => assert.fail(), () => assert.fail(), undefined, 'en')
  await update()
  const count = () => doc.querySelectorAll('#machines .warnings:not([hidden])').length
  assert.equal(count(), 0)
  assert.equal(desktop.badges.at(-1)?.text, '0')
  for (const enabled of [true, false]) {
    await desktop.api.settings.set(preferenceKey, { waitWarning: { enabled, minutes: 12 } })
    await update()
    assert.equal(count(), enabled ? 2 : 0)
    assert.equal(desktop.badges.at(-1)?.text, enabled ? '2' : '0')
    assert.equal(get('#waiting .jobWarning').hidden, !enabled)
    if (enabled) {
      assert.match(get('#waiting .jobWarning').title, /over 12 min/)
      assert.match(get('#machines .warnings').title, /12 min/)
    }
    assert.deepEqual((await desktop.local()).problems, sample().problems)
    assert.deepEqual((await desktop.read())[0].snapshot!.problems, sample().problems)
  }
})

test('a ticket or worker can bring a paired workspace window forward but a closed window never redirects the user', async t => {
  const { doc, get, click } = panelDOM(t)
  const orca = mockOrca()
  const peer = machine()
  peer.peerName = 'Test host'
  peer.workers = [{ ...worker, workspace: 'workspace', workspaceName: 'Prepare a report' }]
  const job = peer.snapshot!.jobs.waiting[0]
  job.dispatchId = worker.dispatchId
  peer.worktrees = {}
  const view = { hostId: 'runtime:peer', workspaceKey: 'workspace' }
  const windowKey = 'window-12'
  const windows = [{ live: true, windowKey, kind: 'workspace', view: { activeWorkspace: view },
    claims: [{ ...view, kind: 'workspace' }] }]
  const focused: string[] = []
  const run = (async (args: string[]) => {
    if (args[0] !== 'window') return fakeCli()(args)
    if (args[1] === 'list') return { windows }
    focused.push(args[3])
    return { focused: true, windowKey: args[3] }
  }) as Cli
  t.after(connect(orca.api, {
    async read() { return [peer] },
    async priority() { return assert.fail() },
    close() {}
  }, run))
  let action: ReturnType<typeof orca.focus> | undefined
  const draw = machineView(doc, () => assert.fail(), () => assert.fail(), r => { action = orca.focus(r) })
  const [linked] = await orca.read('pl')
  draw(linked)
  assert.ok(get('#waiting .label').classList.contains('linked'))
  click('#waiting .label')
  assert.deepEqual(await action, { ok: true })
  click('#waiting .disclosure')
  click('#waiting .owner button')
  assert.deepEqual(await action, { ok: true })
  windows.length = 0
  click('#waiting .label')
  assert.equal((await action)?.ok, false)
  draw((await orca.read())[0])
  assert.ok(!get('#waiting .label').classList.contains('linked'))
  assert.match(get('#waiting .owner button').title, /Prepare a report/)
  click('#waiting .owner button')
  assert.equal((await action)?.ok, false)
  click('#waiting .label')
  assert.equal(get('#waiting .jobDetails').hidden, true)
  assert.deepEqual(focused, [windowKey, windowKey])
  assert.deepEqual(orca.opened, [])
})

test('the progress channel accepts local and paired work without modifying either HTTP service', async t => {
  const { config } = project(t)
  const orca = mockOrca()
  Object.assign(orca.ports, { estimatedMinutes: 'Run=3' })
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state,
    run: fakeCli(), request: async (_, options) => {
      assert.equal(options?.method, undefined)
      return Response.json(sample())
    }
  })
  t.after(deactivate)
  await activate(orca.api, queues, fakeCli())
  const progress = { done: 2, total: 4, stage: 'half' }
  assert.ok((await orca.progress({ ticket: 13, progress })).ok)
  assert.ok((await orca.progress({ machine: 'peer', ticket: 14, estimate_seconds: 90 })).ok)
  assert.equal((await orca.progress({ machine: 'missing', ticket: 13, progress })).ok, false)
  const [peer, local] = await orca.read()
  assert.deepEqual(local.snapshot!.jobs.running[0].progress, progress)
  assert.deepEqual((await orca.local()).jobs.running[0].progress, progress)
  assert.equal(peer.snapshot!.jobs.running[0].progress, undefined)
  assert.equal(peer.snapshot!.jobs.waiting[0].estimate_seconds, 90)
  assert.ok(!('configured_seconds' in peer.snapshot!.jobs.running[0]))
  assert.equal((await orca.focus({ machine: 'peer', workspace: 'unrelated' })).ok, false)
})

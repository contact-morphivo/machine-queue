import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { focusWorkspace, sidebar } from './focus.ts'
import { fakeCli, machine, signal, worker } from './queue.fixture.ts'
import type { Cli } from './orca.ts'
import { mockOrca } from './worker.fixture.ts'

test('matches sidebar names by host and exact path, including a job without a live worker', async () => {
  const orca = mockOrca()
  const peer = machine()
  peer.worktrees[13] = 'D:/other'
  const space = { id: 'win', hostId: 'runtime:peer', name: 'Rain timing', path: worker.path }
  orca.spaces.push(space, { ...space, hostId: 'local', id: 'local' }, { ...space, id: 'two', path: 'D:/other' })
  const rows = await sidebar(orca.api, [peer, machine('local')])
  assert.deepEqual(rows[0].spaces?.map(s => s.id), ['win', 'two'])
  assert.deepEqual(rows[1].spaces?.map(s => s.id), ['local'])
  const request = { machine: peer.id, workspace: space.id }
  assert.ok((await focusWorkspace(orca.api, rows, request)).ok)
  assert.deepEqual(orca.opened, ['win'])
  const review = { ...request, reviewId: 'request' }
  assert.ok(!(await focusWorkspace(orca.api, rows, review)).ok)
  rows[0].snapshot!.reviews = [{ id: 'request', dispatchId: worker.dispatchId, requester: 'Alex',
    question: 'Continue?', impact: 'Next task' }]
  assert.ok(!(await focusWorkspace(orca.api, rows, { ...review, workspace: 'two' })).ok)
  assert.ok((await focusWorkspace(orca.api, rows, review)).ok)
  rows[0].snapshot!.reviews = []
  assert.ok(!(await focusWorkspace(orca.api, rows, review)).ok)
  assert.deepEqual(orca.opened, ['win', 'win'])
  assert.equal((await focusWorkspace(orca.api, rows, { ...request, workspace: 'local' })).ok, false)
  assert.equal((await focusWorkspace(orca.api, rows, { ...request, workspace: 'unknown' })).ok, false)
  assert.equal(orca.opened.length, 2)
  orca.spaces.length = 0
  assert.equal((await focusWorkspace(orca.api, rows, request)).ok, false)
})

test('the desktop uses the paired environment ID as the workspace host', async () => {
  const orca = mockOrca()
  const peer = machine('pair-id')
  const exact = { id: 'win', name: 'Server workspace', hostId: 'runtime:pair-id', path: worker.path }
  orca.spaces.push(exact, { ...exact, id: 'wrong', hostId: 'runtime:server-id' })
  const rows = await sidebar(orca.api, [peer])
  assert.deepEqual(rows[0].spaces?.map(s => s.id), ['win'])
  assert.ok((await focusWorkspace(orca.api, rows, { machine: peer.id, workspace: 'win' })).ok)
})

test('paired navigation uses only named live workspaces and respects both desktop grants', async () => {
  const orca = mockOrca()
  const peer = machine()
  peer.peerName = 'lab PC'
  const owned = { ...worker, workspace: 'peer-wt', workspaceName: 'Rain timing' }
  peer.workers = [owned, { ...owned, dispatchId: 'two' }, { ...worker, path: 'D:/other' }]
  const [m] = await sidebar(orca.api, [peer])
  assert.deepEqual(m.spaces, [{ id: 'peer-wt', name: 'Rain timing', path: worker.path, hostId: 'runtime:peer', badge: 'lab PC' }])
  const request = { machine: peer.id, workspace: 'peer-wt' }
  const fallback = await focusWorkspace(orca.api, [m], request)
  assert.ok(!fallback.ok && fallback.message.includes('Rain timing') && fallback.message.includes('lab PC'))
  assert.deepEqual(fallback.search, { name: 'Rain timing', host: 'lab PC' })
  orca.spaces.push({ ...m.spaces![0], hostId: 'runtime:other' })
  assert.equal((await focusWorkspace(orca.api, [m], request)).ok, false)
  assert.deepEqual(orca.opened, [])
  orca.spaces.length = 0
  orca.spaces.push({ ...m.spaces![0], badge: undefined })
  assert.equal((await focusWorkspace(orca.api, [m], request)).ok, true)
  assert.deepEqual(orca.opened, ['peer-wt'])
  orca.spaces[0].id = 'another'
  assert.equal((await focusWorkspace(orca.api, [m], request)).ok, false)
  orca.spaces[0].id = 'identity:qualified'
  orca.spaces[0].name = 'Another workspace'
  assert.equal((await focusWorkspace(orca.api, [m], request)).ok, false)
  orca.spaces[0].name = 'Rain timing'
  assert.equal((await focusWorkspace(orca.api, [m], request)).ok, true)
  assert.deepEqual(orca.opened, ['peer-wt', 'identity:qualified'])
  const api = { ...orca.api, grantedCapabilities: ['workspace:read'] } as typeof orca.api
  assert.deepEqual(await sidebar(api, [peer]), [peer])
  assert.equal((await focusWorkspace(api, [m], { machine: peer.id, workspace: 'peer-wt' })).ok, false)
})

test('focus needs fresh window evidence and both grants, ignoring a key supplied by the panel', async () => {
  const orca = mockOrca()
  const peer = machine()
  const view = { workspaceKey: 'workspace', hostId: 'runtime:peer' }
  peer.peerName = 'Test host'
  peer.workers = [{ ...worker, workspace: view.workspaceKey, workspaceName: 'Report' }]
  const entry = { live: true, view: { activeWorkspace: view }, claims: [{ kind: 'workspace', ...view }],
    windowKey: 'desktop-window', kind: 'workspace' }
  const calls: string[][] = []
  const run = (async (args: string[]) => {
    calls.push(args)
    if (args[0] !== 'window') return fakeCli()(args)
    if (args[1] === 'list') return { windows: [entry] }
    return { focused: true, windowKey: args[3] }
  }) as Cli
  const request = { machine: peer.id, workspace: view.workspaceKey, windowKey: 'forged' }
  const rows = await sidebar(orca.api, [peer], run)
  assert.equal((await focusWorkspace(orca.api, rows, request)).ok, false)
  assert.equal((await focusWorkspace(orca.api, rows, request, { run, signal })).ok, true)
  assert.equal((await focusWorkspace(orca.api, rows, request,
    { run: fakeCli({ fail: 'worktree list' }), signal })).ok, false)
  const restricted = { ...orca.api, grantedCapabilities: ['settings:own'] } as typeof orca.api
  assert.deepEqual(await sidebar(restricted, [peer], run), [peer])
  assert.equal((await focusWorkspace(restricted, rows, request, { run, signal })).ok, false)
  assert.deepEqual(calls.map(args => args.slice(0, 2).join(' ')), ['window list', 'worktree list', 'window list', 'window focus'])
  assert.equal(calls.at(-1)![3], entry.windowKey)
  assert.deepEqual(orca.opened, [])
  // The user opened a dedicated window between a poll and a click.
  const cached = await sidebar(orca.api, [peer])
  assert.equal(cached[0].spaces![0].badge, peer.peerName)
  assert.deepEqual(await focusWorkspace(orca.api, cached, request, { run, signal }), { ok: true })
  assert.equal(calls.at(-1)![3], entry.windowKey)
})

test('fails closed on unavailable or ambiguous workspace lists', async () => {
  const orca = mockOrca()
  const space = { id: 'one', name: 'Worktree', hostId: 'runtime:peer', path: worker.path }
  orca.spaces.push(space, { ...space, id: 'two' })
  const m = machine()
  const rows = await sidebar(orca.api, [m])
  assert.deepEqual(rows[0].spaces, [])
  orca.failWorkspace()
  assert.deepEqual(await sidebar(orca.api, [m]), [m])
  assert.equal((await focusWorkspace(orca.api, [{ ...m, spaces: [space] }], { machine: 'peer', workspace: 'one' })).ok, false)
})

test('workspaces without host metadata stay local even when a peer reuses that path', async () => {
  const orca = mockOrca()
  orca.spaces.push({ id: 'my-local-project', name: 'Local project', hostId: null, path: worker.path })
  const [local, remote] = await sidebar(orca.api, [machine('local'), machine('peer')])
  assert.equal(local.spaces?.[0].id, 'my-local-project')
  assert.deepEqual(remote.spaces, [])
})

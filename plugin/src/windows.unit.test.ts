import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { focusWindow, linkWindows } from './windows.ts'
import type { Cli } from './orca.ts'
import { machine, signal, worker } from './queue.fixture.ts'

const ref = { workspaceKey: 'tree', hostId: 'runtime:peer' }
const claim = { ...ref, kind: 'workspace', instanceId: 'original' }
const key = 'window-42'
const entry = { windowKey: key, kind: 'workspace', live: true, claims: [claim], view: { activeWorkspace: ref } }
const tree = { id: ref.workspaceKey, path: worker.path, hostId: 'local', instanceId: 'original' }
const hint = { id: tree.id, name: 'Report', hostId: ref.hostId, path: tree.path, badge: 'Test host' }
const target = { id: tree.id, name: hint.name, hostId: hint.hostId, path: hint.path, windowKey: key }
const host = { ...machine(), spaces: [hint] }

function desktop() {
  const calls: string[][] = []
  const state = { windows: [entry], worktrees: [tree], truncated: false, focused: true, windowKey: key }
  const run = (async (args: string[]) => { calls.push(args); return state }) as Cli
  return { state, run, calls }
}

test('only paired hints need a local desktop lookup and an unavailable CLI leaves the hints intact', async () => {
  const { calls, run } = desktop()
  const local = machine('local')
  assert.deepEqual(await linkWindows([local, { ...host, spaces: [target] }], run), [local, { ...host, spaces: [target] }])
  assert.deepEqual(calls, [])
  assert.deepEqual(await linkWindows([host, local], run), [{ ...host, spaces: [target] }, local])
  assert.deepEqual(calls, [['window', 'list', '--environment', 'local']])
  assert.deepEqual(await linkWindows([host], async () => { throw Error('Unavailable') }), [host])
})

test('a remote name alone cannot identify a window, nor can a different view, host or claim', async () => {
  const { run, state } = desktop()
  const elsewhere = { ...ref, hostId: 'runtime:other' }
  for (const windows of [[], [entry, { ...entry, windowKey: 'two' }], [{ ...entry, live: false }],
    [{ ...entry, windowKey: 'main' }], [{ ...entry, windowKey: 'MAIN' }], [{ ...entry, windowKey: '--help' }],
    [{ ...entry, kind: 'project' }], [{ ...entry, claims: [claim, claim] }],
    [{ ...entry, view: { activeWorkspace: elsewhere } }], [{ ...entry, claims: [{ ...claim, ...elsewhere }] }],
    [{ ...entry, claims: [{ ...claim, kind: 'project' }] }], [{ ...entry, claims: [] }]]) {
    state.windows = windows
    assert.deepEqual(await linkWindows([host], run), [host])
  }
})

test('a fresh exact worktree and a live workspace window are required for every focus request', async () => {
  const { calls, run, state } = desktop()
  const focus = () => focusWindow(run, host.id, target, signal)
  assert.equal(await focus(), true)
  assert.deepEqual(calls.filter(args => args[1] === 'focus'), [['window', 'focus', '--window', key, '--environment', 'local']])
  assert.ok(calls.some(args => args[0] === 'worktree' && args.at(-1) === host.id))
  calls.length = 0
  for (const worktrees of [[], [tree, tree], [{ ...tree, hostId: 'ssh:peer' }],
    [{ ...tree, id: 'moved' }], [{ ...tree, path: 'D:/other' }], [{ ...tree, instanceId: 'again' }]]) {
    state.worktrees = worktrees
    assert.equal(await focus(), false)
  }
  state.worktrees = [tree]
  state.truncated = true
  assert.equal(await focus(), false)
  state.truncated = false
  state.windows = [{ ...entry, windowKey: 'new-window' }]
  assert.equal(await focus(), false)
  state.windows = []
  assert.equal(await focus(), false)
  state.windows = [entry]
  assert.equal(await focusWindow(run, 'another', target, signal), false)
  assert.equal(await focusWindow(run, 'peer', target, AbortSignal.abort()), false)
  assert.ok(!calls.some(args => args[1] === 'focus'))
  state.focused = false
  assert.equal(await focus(), false)
  state.focused = true
  state.windowKey = 'wrong'
  assert.equal(await focus(), false)
})

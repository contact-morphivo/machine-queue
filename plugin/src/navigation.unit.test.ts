import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { desktopSpaces, sidebarHints } from './navigation.ts'
import { machine, worker } from './queue.fixture.ts'

const space = { id: 'win', hostId: 'runtime:peer', name: 'Rain timing', path: worker.path }
const owned = { ...worker, workspace: space.id, workspaceName: space.name }

test('a workspace ID alone is insufficient if Orca lists it on more than one host', () => {
  const local = { ...space, hostId: 'local' }
  assert.deepEqual(desktopSpaces(machine(), [space, local]), [])
  assert.deepEqual(desktopSpaces(machine(), [space, { ...space, id: 'another' }]), [])
  assert.deepEqual(desktopSpaces(machine(), [space, { ...local, id: 'local-repo' }]), [space])
})

test('service job paths and native workspace IDs must refer to the same host', () => {
  const m = machine()
  m.workers = []
  assert.deepEqual(desktopSpaces(m, [space]), [space])
  m.worktrees = {}
  assert.deepEqual(desktopSpaces(m, [space]), [])
  m.workers = [owned]
  assert.deepEqual(desktopSpaces(m, [space]), [space])
})

test('a remote worker name is a manual instruction only, never a click target', () => {
  const m = machine()
  m.peerName = 'lab PC'
  m.workers = [owned, owned, worker, { ...owned, workspaceName: '' }]
  assert.deepEqual(sidebarHints(m, []), [{ ...space, badge: 'lab PC' }])
  const ambiguous = { ...m, workers: [owned, { ...owned, workspace: 'other' }] }
  assert.deepEqual(sidebarHints(ambiguous, []), [])
  assert.deepEqual(sidebarHints(m, [space]), [])
  assert.deepEqual(sidebarHints(m, [{ ...space, path: 'other' }]), [])
  assert.deepEqual(sidebarHints({ ...m, id: 'local' }, []), [])
  assert.deepEqual(sidebarHints({ ...m, peerName: '' }, []), [])
})

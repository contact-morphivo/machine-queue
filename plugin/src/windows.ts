import { listWorktrees, type Cli } from './orca.ts'
import type { Machine, Space } from './protocol.ts'

type Ref = { workspaceKey: string; hostId: string }
type Claim = Ref & { kind: string; instanceId?: string }
type WindowEntry = {
  windowKey: string; live: boolean; kind: string; claims: Claim[]
  view: { activeWorkspace: Ref | null }
}

const local = ['--environment', 'local']
function list(run: Cli, signal?: AbortSignal) {
  return run<{ windows: WindowEntry[] }>(['window', 'list', ...local], signal)
}

// Only a window already displaying the exact paired workspace. A project
// title, an inactive claim or a matching path on another host is insufficient.
function match(windows: WindowEntry[], space: Space) {
  const same = (ref: Ref | null) => ref?.workspaceKey === space.id && ref.hostId === space.hostId
  const candidates = windows.filter(w => w.live && w.kind === 'workspace' && same(w.view.activeWorkspace) &&
    w.claims.length === 1 && w.claims[0].kind === 'workspace' && same(w.claims[0]))
  if (candidates.length !== 1) return
  const { windowKey, claims } = candidates[0]
  if (windowKey.toLowerCase() === 'main' || !/^[a-z0-9][a-z0-9:_.-]*$/i.test(windowKey)) return
  return { windowKey, instanceId: claims[0].instanceId }
}

export async function linkWindows(rows: Machine[], run: Cli) {
  if (!rows.some(row => row.spaces?.some(s => s.badge))) return rows
  try {
    const { windows } = await list(run)
    return rows.map(row => {
      if (!row.spaces) return row
      const spaces = row.spaces.map(space => {
        const found = space.badge && match(windows, space)
        if (!found) return space
        const { badge: _manual, ...target } = space
        return { ...target, windowKey: found.windowKey }
      })
      return { ...row, spaces }
    })
  } catch {
    return rows
  }
}

export async function focusWindow(run: Cli, machine: string, space: Space, signal: AbortSignal) {
  if (space.hostId !== 'runtime:' + machine || signal.aborted) return false
  const { worktrees, truncated } = await listWorktrees(run, machine, signal)
  const owned = worktrees.filter(w => w.id === space.id && w.hostId === 'local')
  if (truncated || owned.length !== 1 || owned[0].path !== space.path) return false
  const active = match((await list(run, signal)).windows, space)
  if (!active || active.windowKey !== space.windowKey || (active.instanceId && active.instanceId !== owned[0].instanceId)) return false
  const reply = await run<{ focused: boolean; windowKey: string }>(
    ['window', 'focus', '--window', active.windowKey, ...local], signal)
  return reply.focused && reply.windowKey === active.windowKey
}

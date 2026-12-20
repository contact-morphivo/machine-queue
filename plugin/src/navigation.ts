import type { Machine, Space } from './protocol.ts'

// workspace.open accepts just an ID. A path match alone cannot disambiguate IDs
// reused across hosts. Never target a chat title, terminal, screen position or row.
export function desktopSpaces(m: Machine, spaces: Space[]) {
  const paths = new Set([...Object.values(m.worktrees), ...m.workers.map(w => w.path)])
  const host = m.id === 'local' ? 'local' : 'runtime:' + m.id
  const candidates = spaces.filter(row => (row.hostId ?? 'local') === host && paths.has(row.path))
  return candidates.filter(space => candidates.filter(other => other.path === space.path).length === 1 &&
    spaces.filter(other => other.id === space.id).length === 1)
    .map(({ id, hostId, path, name }) => ({ id, hostId, path, name }))
}

// A paired name alone is a manual hint. windows.ts can separately prove ownership.
export function sidebarHints(m: Machine, spaces: Space[]): Space[] {
  const badge = m.peerName
  if (m.id === 'local' || !badge) return []
  const byId = new Map<string, Space>()
  for (const { workspace: id, workspaceName: name, path } of m.workers) {
    if (!id || !name || spaces.some(s => s.path === path || s.id === id)) continue
    byId.set(id, { id, name, path, hostId: 'runtime:' + m.id, badge })
  }
  const hints = [...byId.values()]
  return hints.filter(hint => !hints.some(other => other !== hint && other.path === hint.path))
}

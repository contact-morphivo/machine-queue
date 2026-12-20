import type { OrcaWorkerApi } from 'orca/worker'
import type { Focus, FocusResult, Machine, Space } from './protocol.ts'
import { t } from './messages.ts'
import { requests, reviewTarget } from './assignments.ts'
import { desktopSpaces, sidebarHints } from './navigation.ts'
import { focusWindow, linkWindows } from './windows.ts'
import type { Cli } from './orca.ts'

const permitted = (orca: OrcaWorkerApi) => orca.grantedCapabilities.includes('workspace:read') &&
  orca.grantedCapabilities.includes('workspace:write')

export async function sidebar(orca: OrcaWorkerApi, rows: Machine[], run?: Cli): Promise<Machine[]> {
  if (!permitted(orca)) return rows
  try {
    const { workspaces } = await orca.host.call('workspace.list')
    const paired = rows.map(m => {
      const spaces = desktopSpaces(m, workspaces)
      spaces.push(...sidebarHints(m, workspaces))
      return { ...m, spaces }
    })
    return run ? linkWindows(paired, run) : paired
  } catch {
    return rows
  }
}

type Desktop = { run: Cli; signal: AbortSignal }

export async function focusWorkspace(orca: OrcaWorkerApi, current: Machine[], request: Focus,
                                     desktop?: Desktop): Promise<FocusResult> {
  const machine = current.find(row => row.id === request?.machine)
  const space = machine?.spaces?.find(row => row.id === request.workspace)
  if (!machine || !space || !permitted(orca)) return { ok: false, message: t('staleWorker') }
  if (request.reviewId !== undefined) {
    const item = requests(machine).find(row => row.id === request.reviewId)
    if (reviewTarget(machine, item?.dispatchId, item?.ticket)?.id !== space.id) return { ok: false, message: t('staleWorker') }
  }
  if (!space.badge) return activate(orca, machine, space, desktop)

  // A workspace or dedicated window can become available between two polls.
  const [fresh] = await sidebar(orca, [machine], desktop?.run)
  const target = fresh.spaces?.find(s => !s.badge && s.hostId === space.hostId && s.path === space.path &&
    (s.id === space.id || (s.id.startsWith('identity:') && s.name === space.name)))
  if (target) return activate(orca, fresh, target, desktop)
  return { ok: false, message: t('pickSidebar', space.name, space.badge), search: { name: space.name, host: space.badge } }
}

async function activate(orca: OrcaWorkerApi, machine: Machine, space: Space, desktop?: Desktop): Promise<FocusResult> {
  try {
    if (space.windowKey) {
      if (desktop && await focusWindow(desktop.run, machine.id, space, desktop.signal)) return { ok: true }
      return { ok: false, message: t('staleWorker') }
    }
    const { workspaces } = await orca.host.call('workspace.list')
    if (!desktopSpaces(machine, workspaces).some(row => row.id === space.id && row.path === space.path)) {
      return { ok: false, message: t('staleWorker') }
    }
    const result = await orca.host.call('workspace.open', { workspaceId: space.id })
    if (result.opened) return { ok: true }
  } catch { /* No new tab or agent is created on failure. */ }
  return { ok: false, message: t('notFocused') }
}

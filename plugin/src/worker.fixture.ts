import type { OrcaWorkerApi } from 'orca/worker'
import type { Change, Control, Focus, Lookup, Machine, Priority, Report, Result, Snapshot, Space, Suggestion, Update } from './protocol.ts'
import type { Overrides } from './provider/service.ts'
import type { Level } from './levels.ts'
import { signal } from './queue.fixture.ts'

export function mockOrca() {
  const handlers = new Map<string, (data: unknown, context: { signal: AbortSignal }) => Promise<unknown>>()
  const badges: { text: string; tone: string }[] = []
  const ports: Overrides = {}
  const spaces: Space[] = []
  const opened: string[] = []
  let fail = false
  let changed: (() => Promise<void>) | undefined
  function register(name: string, handler: never) { handlers.set(name, handler) }
  const api = {
    grantedCapabilities: ['settings:own', 'workspace:read', 'workspace:write'],
    commands: { register }, panels: { handle: register },
    host: { async call(method: string, item: { workspaceId: string } & typeof badges[number]) {
      if (method === 'statusBar.update') return badges.push(item)
      if (fail) throw new Error('test failure')
      if (method === 'workspace.list') return { workspaces: spaces }
      if (method === 'workspace.open') { opened.push(item.workspaceId); return { opened: true } }
      throw new Error(method)
    } },
    settings: {
      get: async () => ports,
      async set(key: string, value: unknown) { Object.assign(ports, { [key]: value }); await changed?.() },
      onDidChange(fn: () => Promise<void>) {
        changed = fn
        return { dispose() { changed = undefined } }
      }
    }
  } as unknown as OrcaWorkerApi
  function request<T>(name: string, data?: unknown) {
    return handlers.get(name)!(data, { signal }) as Promise<T>
  }
  return {
    api, badges, ports, spaces, opened, failWorkspace: () => { fail = true },
    changed: () => changed?.(), open: () => request('queue.open'),
    focus: (data: Focus) => request<Result>('queue.focus', data),
    read: (locale?: string, refresh?: boolean) => request<Machine[]>('queue.read', { locale, refresh }),
    priorities: () => request<Level[]>('queue.priorities'),
    local: () => request<Snapshot>('queue.local'),
    progress: (report: Report) => request<Result>('queue.progress', report),
    suggest: (work: Lookup) => request<Suggestion | null>('queue.suggest', work),
    control: (update: Update) => request<Result>('queue.control', update),
    localControl: (edit: Control) => request<Result>('queue.localControl', edit),
    priority: (change: Priority) => request<Result>('queue.priority', change),
    localPriority: (change: Change) => request<Result>('queue.localPriority', change)
  }
}

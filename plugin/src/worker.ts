import type { OrcaWorkerApi } from 'orca/worker'
import { synchronizer } from './reminders.ts'
import { poll } from './constants.ts'
import { notifications } from './notifications.ts'
import { reports } from './progress.ts'
import { setLanguage, t } from './messages.ts'
import { levels } from './levels.ts'
import { preferences as settingsFor, type Interval } from './preferences.ts'
import { focusWorkspace, sidebar } from './focus.ts'
import { cli, openPanel, type Cli } from './orca.ts'
import { connected, disconnected, retain, splitProblems, visibleProblems, type Machine, type QueueSource, type Result } from './protocol.ts'
import { configuration } from './provider/service.ts'
import { MachineQueues } from './provider/source.ts'

export function badge(machines: Machine[]) {
  const rows = machines.map(m => ({ m, problems: visibleProblems(m) }))
  const { errors, warnings } = splitProblems(rows.flatMap(row => row.problems))
  const count = errors.length + warnings.length
  const missing = !machines.length || machines.some(disconnected)
  const detail = rows.map(({ m, problems }) => {
    const state = m.snapshot ? splitProblems(problems).summary || '0' : t('connecting')
    return m.name + ' · ' + (disconnected(m) ? t('offline') : state)
  })
  const text = errors.length && warnings.length ? `⊗ ${errors.length}  △ ${warnings.length}` : String(count)
  return {
    id: 'problems',
    text: missing && !count ? '?' : machines.some(m => m.snapshot) ? text : '…',
    icon: count ? 'warning' as const : 'layers' as const,
    tone: errors.length ? 'danger' as const : missing || count ? 'warning' as const : 'neutral' as const,
    tooltip: [t('problems'), ...detail].join('   ')
  }
}

async function change(action: () => Promise<Result>): Promise<Result> {
  try {
    return await action()
  } catch {
    // POST may already have reached the service. Never retry a write automatically.
    return { ok: false, message: t('uncertain') }
  }
}

type Preferences = Pick<Machine, 'language' | 'priorityLevels' | 'waitWarning'>
export function connect(orca: OrcaWorkerApi, source: QueueSource, run: Cli, book = reports(),
                        preferences: Preferences = {}, interval: () => Interval | undefined = () => undefined) {
  const synchronize = synchronizer(source)
  let reading: Promise<Machine[]> | undefined
  let lastRead = 0
  let last: Machine[] = []
  let previous = ''
  let stopped = false
  const notify = notifications(orca, () => !stopped)
  let readErrors = 0

  async function report(machines: Machine[]) {
    const item = badge(machines)
    const key = JSON.stringify(item)
    if (previous === key || stopped) return
    try {
      await orca.host.call('statusBar.update', item)
      previous = key
    } catch { /* No status bar on a headless server. */ }
  }

  let refreshing = false
  let again: Promise<Machine[]> | undefined
  function read(refresh = false): Promise<Machine[]> {
    // A refresh asked during a plain read must not reuse that read: it skipped the scan.
    if (reading && refresh && !refreshing) {
      return again ??= reading.catch(() => undefined).then(() => {
        again = undefined
        return read(true)
      })
    }
    refreshing = reading ? refreshing : refresh
    reading ??= source.read(refresh).then(async machines => {
      await synchronize(machines, interval())
      readErrors = 0
      const rows = machines.map(m => m.snapshot ? { ...m, snapshot: book.observe(m.id, m.snapshot) } : m)
      last = await sidebar(orca, retain(last, rows).map(m => ({ ...m, ...preferences })), run)
      void report(last)
      void notify(last)
      return last
    }).catch(error => {
      if (++readErrors >= poll.alertAfter) void report([])
      throw error
    }).finally(() => {
      lastRead = Date.now()
      reading = undefined
    })
    return reading
  }

  orca.commands.register('queue.open', async (_, { signal }) => {
    await openPanel(run, signal)
    return ''
  })
  orca.panels.handle('queue.read', input => {
    if (typeof input?.locale === 'string') setLanguage(input.locale, preferences.language)
    return read(Boolean(input?.refresh))
  })
  const priorities = () => levels(preferences.priorityLevels)
  orca.panels.handle('queue.priorities', priorities)
  orca.panels.handle('queue.priority', (request, { signal }) => {
    if (!priorities().some(level => level.value === request?.priority)) {
      return { ok: false as const, message: t('invalidLevels') }
    }
    return change(() => source.priority(request, signal))
  })
  orca.panels.handle('queue.focus', (request, { signal }) => focusWorkspace(orca, last, request, { run, signal }))
  orca.panels.handle('queue.control', (request, { signal }) => change(async () =>
    source.control ? source.control(request, signal) : { ok: false, message: t('unavailable') }))
  orca.panels.handle('queue.suggest', async query => {
    const row = (await read()).find(m => m.id === (query?.machine ?? 'local'))
    return connected(row) && query?.class ? book.suggest(query) : null
  })
  orca.panels.handle('queue.progress', async request => {
    const row = (await read()).find(m => m.id === (request?.machine ?? 'local'))
    if (request?.dispatchId) {
      const owner = row?.workers.find(w => w.dispatchId === request.dispatchId)
      const path = row?.worktrees[request.ticket]
      if (!owner || (path && path !== owner.path)) return { ok: false as const, message: t('staleWorker') }
    }
    return book.record(connected(row) ? row!.snapshot : null, request)
  })
  const background = () => {
    if (Date.now() - lastRead >= poll.background - poll.panel) void read().catch(() => undefined)
  }
  background()
  const timer = setInterval(background, poll.background)
  timer.unref()
  return () => {
    stopped = true
    clearInterval(timer)
    source.close()
  }
}

let close: (() => void) | undefined
export default async function activate(orca: OrcaWorkerApi,
    source = new MachineQueues(configuration(), orca.log), run: Cli = cli) {
  const preferences: Preferences = {}
  let interval: Interval | undefined
  const apply = async () => {
    const stored = await orca.settings.get()
    const options = settingsFor(stored)
    interval = options.reminder
    preferences.language = String(stored.language ?? 'auto')
    setLanguage(Intl.DateTimeFormat().resolvedOptions().locale, preferences.language)
    preferences.priorityLevels = options.priorityLevels
    preferences.waitWarning = options.waitWarning
    source.setPorts(options)
  }
  await apply()
  const subscription = orca.settings.onDidChange(() => {
    apply().catch(() => orca.log('Settings change not applied. Keeping the previous settings.'))
  })
  const book = reports()
  orca.panels.handle('queue.local', async (_, { signal }) => {
    const { observed: _session, ...state } = book.observe('local', await source.localState(signal))
    return state
  })
  orca.panels.handle('queue.localControl', (request, { signal }) =>
    change(() => source.localQueue().control(request, signal)))
  orca.panels.handle('queue.localPriority', (request, { signal }) =>
    change(() => source.localQueue().priority(request, signal)))
  const stop = connect(orca, source, run, book, preferences, () => interval)
  close = () => { subscription.dispose(); stop() }
}

export function deactivate() {
  close?.()
  close = undefined
}

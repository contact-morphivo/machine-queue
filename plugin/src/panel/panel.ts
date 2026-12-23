import { connected, disconnected, localMachine, retain, type Focus, type FocusResult, type Machine, type Priority, type Report, type Result } from '../protocol.ts'
import { poll, second, timeout } from '../constants.ts'
import { lang, setLanguage, t, type Message } from '../messages.ts'
import { levels } from '../levels.ts'
import { requests } from '../assignments.ts'
import { find, reconcile, write } from './dom.ts'
import { priorityEditor } from './priority.ts'
import { estimateEditor } from './estimate.ts'
import { manualActions } from './manual.ts'
import { machineView } from './view.ts'
import { modeControl } from './modes.ts'
import { blocksControl, headroomControl } from './headroom.ts'
import { sections } from './sections.ts'
import { splitProblems, visibleProblems, type Update } from '../protocol.ts'
import { hostCpu } from './cpu.ts'
import { panelPreferences } from './preferences.ts'
import { workspaceLookup } from './lookup.ts'

function translate(doc: Document) {
  doc.documentElement.lang = lang()
  for (const node of doc.querySelectorAll<HTMLElement>('[data-msg]')) write(node, t(node.dataset.msg as Message))
  for (const node of doc.querySelectorAll<HTMLElement>('[data-empty]')) node.dataset.text = t(node.dataset.empty as Message)
  for (const node of doc.querySelectorAll<HTMLElement>('[data-tip]')) {
    node.title = t(node.dataset.tip as Message)
    node.setAttribute('aria-label', node.title)
  }
}

function noticeFor(machine: Machine) {
  if (disconnected(machine)) return machine.snapshot ? '' : machine.error || t('offline')
  if (!connected(machine)) return machine.snapshot ? '' : t('connecting')
  if (!levels(machine.priorityLevels).length) return t('invalidLevels')
  return ''
}

function flags(tab: HTMLElement, machine: Machine) {
  const counts = splitProblems(visibleProblems(machine))
  for (const kind of ['errors', 'warnings'] as const) {
    const icon = find(tab, '.' + kind)
    const n = counts[kind].length
    icon.hidden = !n
    icon.title = kind === 'warnings' ? counts.warningLabel : t(kind, n)
    icon.setAttribute('aria-label', icon.title)
    write(find(icon, 'b'), n || '')
  }
  const hand = find(tab, '.hand')
  const count = requests(machine).length
  hand.hidden = !count
  hand.title = count ? [!connected(machine) && t('last'), t('needsYou'), count].filter(Boolean).join(' · ') : ''
  hand.setAttribute('aria-label', hand.title)
  return [hand.title, counts.summary].filter(Boolean).join('\n')
}

type Save<T> = (request: T) => Promise<Result>

export function panel(doc: Document, read: (force: boolean) => Promise<Machine[]>,
                      save: Save<Priority>, estimate: Save<Report>, focus?: (data: Focus) => Promise<FocusResult>, locale: string = lang(),
                      control: Save<Update> = async () => ({ ok: false, message: t('unavailable') })) {
  const tabs = find(doc, '#machines')
  const template = find<HTMLTemplateElement>(doc, '#hostTab')
  const feedback = find(doc, '#feedback')
  const navigation = find(doc, '#navigation')
  const lookup = workspaceLookup(doc)
  const refresh = find<HTMLButtonElement>(doc, '#refresh')
  let rows: Machine[] = []
  let current = ''
  let notice = ''
  let attempt = 0
  let pending = false
  let afterWrite = false
  function workspaceStatus(message = '', failed = false) {
    navigation.title = message
    navigation.tabIndex = failed ? 0 : -1
    write(navigation, message)
  }
  function clearNavigation() {
    attempt++
    lookup.close()
    workspaceStatus()
  }
  const done = (message: string) => {
    notice = message
    clearNavigation()
    if (pending) afterWrite = true
    else void update()
  }
  const editor = priorityEditor(doc, save, done)
  const time = estimateEditor(doc, estimate, done, control)
  const endManual = manualActions(doc, control, () => done(''))
  const modes = modeControl(doc, control, done)
  const headroom = headroomControl(doc, control, done)
  const blocks = blocksControl(doc, control, done)
  const navigate = focus && (async (request: Focus) => {
    const id = ++attempt
    const selected = current
    workspaceStatus(t('opening'))
    let result: FocusResult
    try {
      result = await focus(request)
    } catch { result = { ok: false, message: t('notFocused') } }
    if (id !== attempt || selected !== current) return
    if (result.search) lookup.show(result.search)
    const message = result.ok || result.search ? '' : result.message
    workspaceStatus(message, !!message)
  })
  const render = machineView(doc, editor.open, time.open, navigate)
  const pages = sections(doc, navigate, (id, ticket) => {
    current = id
    clearNavigation()
    find(doc, '#showQueue').click()
    show()
    render.jump(ticket)
  })
  setLanguage(locale)
  translate(doc)

  // This computer opens first. Another connected queue opens only when this one cannot be read.
  const active = () => rows.find(m => m.id === current) ?? rows.find(m => m.id === localMachine && connected(m)) ??
    rows.find(connected) ?? rows[0]
  function show() {
    const machine = active()
    editor.update(machine)
    time.update(machine)
    if (!machine) return write(feedback, t('bridgeError'))
    const previous = lang()
    setLanguage(locale, machine.language)
    if (lang() !== previous) translate(doc)
    if (current !== machine.id) clearNavigation()
    current = machine.id
    const createTab = () => template.content.firstElementChild!.cloneNode(true) as HTMLButtonElement
    reconcile(tabs, rows, m => m.id, createTab, (tab, m) => {
      tab.setAttribute('aria-pressed', String(m.id === current))
      tab.classList.toggle('offline', disconnected(m))
      const cpu = hostCpu(m)
      tab.title = [m.detail, m.error, cpu.title, flags(tab, m)].filter(Boolean).join('\n')
      write(find(tab, '.hostName'), m.name)
      write(find(tab, '.tabCpu'), cpu.compact)
      find(tab, '.reading').setAttribute('aria-label', cpu.title)
      tab.onclick = () => { current = m.id; notice = ''; clearNavigation(); show() }
    })
    write(feedback, noticeFor(machine) || notice)
    feedback.classList.toggle('cycle', disconnected(machine))
    notice = ''
    render(machine)
    endManual(machine)
    modes(machine, rows)
    headroom(machine)
    blocks(machine)
    pages(machine, rows)
  }

  async function update(force = false) {
    if (pending) return
    pending = refresh.disabled = true
    try {
      const next = await read(force)
      if (!next.length) throw new Error('Empty queue response')
      rows = retain(rows, next)
    } catch {
      rows = retain(rows, rows.map(row => ({ ...row, failures: undefined, error: t('bridgeError') })))
    } finally {
      pending = refresh.disabled = false
    }
    show()
    if (afterWrite) { afterWrite = false; void update() }
  }
  refresh.onclick = () => { clearNavigation(); void update(true) }
  return Object.assign(update, { tick: render.tick, machines: () => rows, managed: () => !!active()?.snapshot?.status.instance })
}

export function startPanel(doc: Document, frame: typeof orca,
                           repeat: (handler: () => void, interval: number) => void) {
  const save: Save<Update> = data => frame.plugin.request('queue.control', data, { timeoutMs: timeout.panel })
  const update = panel(doc,
    refresh => frame.plugin.request('queue.read', { refresh, locale: frame.locale }, { timeoutMs: timeout.panel }),
    data => frame.plugin.request('queue.priority', data, { timeoutMs: timeout.panel }),
    data => frame.plugin.request('queue.progress', data, { timeoutMs: timeout.panel }),
    data => frame.plugin.request('queue.focus', data), frame.locale, save)
  panelPreferences(doc, frame.settings, update.managed, () => { void update(true) }, update.machines, save)
  repeat(() => { void update() }, poll.panel)
  repeat(update.tick, second)
  return update()
}

if (typeof document !== 'undefined') void startPanel(document, orca, window.setInterval.bind(window))

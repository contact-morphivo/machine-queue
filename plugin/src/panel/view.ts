import { connected, disconnected, splitProblems, visibleProblems, type Focus, type Job, type Machine, type Snapshot, type Worker } from '../protocol.ts'
import { percent, poll, second } from '../constants.ts'
import { lang, t } from '../messages.ts'
import { levels, priorityInfo, type Level } from '../levels.ts'
import { assignments } from '../assignments.ts'
import { button, find, reconcile, reveal, write } from './dom.ts'
import { graphPanel } from './graph.ts'
import { disclosures } from './details.ts'
import { accessNote, renderAccess, renderHuman, upcomingStart } from './access.ts'
import { age, attempt, brief, category, explanation, help, problem, reservation } from './labels.ts'
import { timeline, estimateCaption } from './timeline.ts'
import { runtime } from './forecast.ts'
import { rangeText } from './margin.ts'
import { sampleClock } from './clock.ts'
import { hostCpu, percentage } from './cpu.ts'

type Edit = (machine: Machine, job: Job, anchor?: HTMLElement) => void
const short = (path: string) => path.split(/[/\\]/).pop()
const agent = (w: Worker) => w.agent.split('/')[0]
const jobs = (s: Snapshot) => [...s.jobs.running, ...s.jobs.waiting]

function resources(row: HTMLElement, job: Job) {
  const values = reservation(job)
  const requested = { cpu: job.cores, ram: job.mem_gb, gpu: job.gpu_slots }
  const root = find(row, '.resources')
  root.hidden = Object.values(requested).every(value => value === 0)
  root.title = t('resourceHelp')
  root.setAttribute('aria-label', t('reserved'))
  write(find(root, '.reservation'), t('reserved'))
  for (const kind of ['cpu', 'ram', 'gpu'] as const) {
    const node = find(root, '.' + kind)
    write(node, values[kind])
    node.parentElement!.hidden = requested[kind] === 0
    node.parentElement!.title = t(kind === 'cpu' ? 'cpuHelp' : kind === 'ram' ? 'ramHelp' : 'gpuHelp')
  }
  renderAccess(find(row, '.mode'), job)
  const note = find(row, '.accessNote')
  write(note, accessNote(job))
  note.hidden = !note.textContent
  const icon = find(row, '.compactMode')
  renderAccess(icon, job)
  icon.setAttribute('aria-label', find(icon, 'span').textContent!)
}

function progress(row: HTMLElement, job: Job) {
  const root = find(row, '.progress')
  root.hidden = !job.progress
  if (!job.progress) return
  const { done, total, stage } = job.progress
  const meter = find(root, 'progress')
  meter.setAttribute('aria-label', t('work'))
  meter.setAttribute('max', String(total))
  meter.setAttribute('value', String(done))
  write(find(root, 'span'), [stage, done + '/' + total, Math.floor(done / total * percent) + '%'].filter(Boolean).join(' · '))
}

function dependency(row: HTMLElement, state: Snapshot, job: Job, waiting: boolean) {
  const text = explanation(job, waiting)
  const reason = help(job, state)
  const toggle = find(row, '.help')
  const description = find(row, '.helpText')
  find(row, '.wait').hidden = !text
  write(find(row, '.reason'), text)
  toggle.hidden = !reason
  toggle.title = reason
  toggle.setAttribute('aria-label', t('why'))
  if (!reason) description.hidden = true
  write(description, reason)
  toggle.onclick = () => {
    description.hidden = !description.hidden
    toggle.setAttribute('aria-expanded', String(!description.hidden))
  }
}

function priorityButton(row: HTMLElement, m: Machine, job: Job, waiting: boolean, edit: Edit, choices: Level[]) {
  const value = priorityInfo(choices, job.priority, job)
  const summary = find(row, '.priorityScore')
  summary.hidden = !value.bonus
  write(summary, value.bonus)
  const priority = find<HTMLButtonElement>(row, '.priority')
  write(find(priority, 'span'), value.label)
  priority.disabled = !connected(m) || !waiting || !job.alive || job.priority == null || !choices.length
  const info = value.title + (value.unlisted ? ' · ' + t('prioritySource', choices.map(v => v.value).join(', ')) : '')
  priority.title = [priority.disabled ? '' : t('change'), info, job.priority_author, 'PID ' + job.pid].filter(Boolean).join(' · ')
  priority.setAttribute('aria-label', info + ' · #' + job.ticket)
  priority.onclick = () => edit(m, job)
}

function indicators(row: HTMLElement, state: Snapshot, ticket: number) {
  const { errors, warnings } = splitProblems(state.problems.filter(p => p.tickets.includes(ticket)))
  for (const [selector, items] of [['.jobWarning', warnings], ['.jobError', errors]] as const) {
    const icon = find(row, selector)
    icon.hidden = !items.length
    icon.title = items.map(problem).join('\n')
    icon.setAttribute('aria-label', icon.title)
  }
}

function connection(doc: Document, m: Machine) {
  const icon = find(doc, '#connection')
  const ok = connected(m)
  const stamp = m.snapshot && new Date(m.snapshot.status.sampled_at * second)
  const detail = stamp && t('last') + ' · ' + stamp.toLocaleString(lang())
  const alert = disconnected(m)
  const state = ok ? t('connected') : alert ? t('offline') : t('retry', m.failures!, poll.alertAfter)
  const message = [state, m.detail, m.error, detail].filter(Boolean).join('\n')
  icon.className = ok ? 'active' : alert ? 'cycle' : 'retrying'
  icon.title = message
  icon.setAttribute('aria-label', message)
  const activity = find(doc, '#state')
  if (alert) {
    activity.className = 'cycle'
    write(activity, t('readonly'))
    activity.title = message
  } else if (m.snapshot) {
    const { paused, pause_reason } = m.snapshot.status
    activity.className = paused ? 'pending' : 'active'
    write(activity, t(paused ? 'paused' : 'busy'))
    activity.title = pause_reason
  }
  write(find(doc, '#stamp'), stamp ? stamp.toLocaleTimeString(lang(), { hour12: false }) : '')
}

function capacity(doc: Document, machine: Machine) {
  const memory = find(doc, '#memory')
  const ram = machine.snapshot!.status.free_ram_gb
  write(memory, ram === null ? t('noData') : t('free', ram.toLocaleString(lang())))
  memory.parentElement!.title = t('freeHelp')
  const cpu = find(doc, '#cpuUsage')
  const reading = hostCpu(machine)
  write(cpu, reading.text)
  cpu.parentElement!.title = reading.title
}

function measured(row: HTMLElement, job: Job) {
  const usage = find(row, '.usage')
  usage.hidden = job.cpu_percent === undefined || !job.alive
  write(usage, t('taskCpu', percentage(job.cpu_percent)))
  usage.title = t('taskCpuHelp')
}

// A forecast inferred from history or progress does not silence a missing estimate notice.
function showNotice(row: HTMLElement, job: Job, elapsed: number, running: boolean) {
  const flag = find(row, '.runtimeAlert')
  const missing = job.timing_alert === 'unestimated' || !job.estimate_seconds
  const limit = job.estimate_max_seconds
  const extra = elapsed - (limit ?? job.estimate_seconds ?? 0)
  flag.hidden = !running || (!missing && (limit == null ? extra < 0 : extra <= 0))
  if (flag.hidden) return
  flag.classList.toggle('late', !missing)
  flag.classList.toggle('pending', missing)
  write(flag, missing ? t('noJobEstimate') : t(limit == null ? 'extraTime' : 'pastMargin', age(extra, 0)))
}

function compareTime(row: HTMLElement, job: Job, sample: number, running: boolean) {
  const box = find(row, '.comparison')
  const elapsed = Math.max(0, sample - (job.attempt_since ?? job.since))
  const active = running && job.alive && job.retry_state !== 'waiting' && (!job.state || job.state === 'running')
  showNotice(row, job, elapsed, active)
  const hint = active && runtime(job, elapsed)
  box.hidden = !hint
  if (!hint) return
  const delta = elapsed - hint.seconds
  write(find(box, '.planLabel'), t('planLabel'))
  write(find(box, '.planTime'), age(hint.seconds, 0))
  write(find(box, '.ranLabel'), t('ranLabel'))
  write(find(box, '.ranTime'), age(elapsed, 0))
  write(find(box, '.deltaLabel'), t(delta >= 0 ? 'timeOver' : 'timeUntil'))
  const difference = find(box, '.deltaTime')
  difference.classList.toggle('late', job.estimate_max_seconds == null ? delta >= 0 : elapsed > job.estimate_max_seconds)
  write(difference, (delta >= 0 ? '+' : '') + age(Math.abs(delta), 0))
  const initial = job.initial_seconds
  const original = initial && initial !== hint.seconds && t('firstTime', age(initial, 0))
  write(find(box, '.timeSource'), [hint.basis, rangeText(job), original].filter(Boolean).join(' · '))
}

function editCaption(job: Job, row: HTMLElement) {
  if (!find(row, '.comparison').hidden) return t(job.estimate_seconds ? 'reviseTime' : 'customTime')
  return estimateCaption(job.estimate_seconds)
}

export function machineView(doc: Document, edit: Edit, estimate: Edit, focus?: (data: Focus) => void, now?: () => number) {
  const clock = sampleClock(now)
  const details = disclosures()
  const showGraph = graphPanel(doc, jump, details)
  const get = (s: string) => find(doc, s)
  const main = get('main')
  const template = find<HTMLTemplateElement>(doc, '#job')
  let previous = ''
  let visibleHost = ''
  let current: Machine
  let choices: Level[]
  const drawTime = timeline(doc, jump, (job, row) => {
    if (details.current() !== job.ticket) details.choose(row, job)
    estimate(current, job, find<HTMLElement>(row, '.jobDetails'))
  }, () => choices)

  function jump(ticket: number) {
    const card = main.querySelector<HTMLElement>(`#overview article[data-key="${ticket}"]`)
    if (!card) return
    if (find(card, '.jobDetails').hidden) find(card, '.disclosure').click()
    reveal(card)
  }

  function open(w: Worker) {
    const space = current.spaces?.find(row => row.path === w.path)
    if (focus && space) return focus({ machine: current.id, workspace: space.id })
    const row = [...get('#workers').children].find(el => (el as HTMLElement).dataset.key === w.dispatchId)
    if (row) reveal(row as HTMLElement)
  }

  function workerLink(root: HTMLElement, w: Worker, name: string, reported = false) {
    const space = current.spaces?.find(row => row.path === w.path)
    const workspace = space?.name || w.workspaceName
    const caption = workspace ? workspace + ' · ' + agent(w) : name
    const action = space?.badge ? t('findSpace', caption) : caption + (space ? ' ↗' : '')
    const link = button(root, action, () => open(w))
    if (reported) {
      const by = doc.createElement('span')
      by.textContent = t('reportedBy') + ' '
      link.prepend(by)
    }
    const hint = space?.badge ? t('pickSidebar', space.name, space.badge) : t(space ? 'openSpace' : 'workers')
    link.title = [hint, t(reported ? 'reportedId' : 'matched'), w.path, w.dispatchId, w.taskId].join('\n')
    link.disabled = !space && root.parentElement?.id === 'workers'
  }

  function owners(root: HTMLElement, m: Machine, job: Job) {
    root.replaceChildren()
    root.title = ''
    const path = m.worktrees[job.ticket]
    const owners = assignments(m, job)
    if (!owners.length) {
      if (job.dispatchId) return write(root, t('reportedId') + ' · ' + job.dispatchId)
      const space = m.spaces?.find(row => row.path === path)
      if (space && !space.badge && focus) {
        button(root, space.name + ' ↗', () => focus({ machine: current.id, workspace: space.id })).title = path
        return
      }
      const evidence = [job.worktree, job.branch].filter(Boolean).join(' · ')
      write(root, [evidence, t('unlinked')].filter(Boolean).join(' · '))
      root.title = path || t('ownerHelp')
      return
    }
    const shared = owners.length > 1
    if (shared) root.append(t('shared') + ' · ' + short(path))
    for (const w of owners) {
      workerLink(root, w, (shared ? w.dispatchId : short(w.path)) + ' · ' + agent(w), !!job.dispatchId)
    }
  }

  function jobLink(row: HTMLElement, m: Machine, job: Job) {
    const label = find<HTMLButtonElement>(row, '.label')
    const { name, description: text } = brief(job)
    const description = find(row, '.jobDescription')
    write(label, name)
    write(description, text)
    description.hidden = !text
    description.title = text
    const matches = assignments(m, job)
    const path = job.dispatchId ? matches[0]?.path : m.worktrees[job.ticket]
    const space = path && m.spaces?.find(item => item.path === path)
    const enabled = !!(space && !space.badge && focus)
    label.classList.toggle('linked', enabled)
    label.title = enabled ? job.label + ' · ' + t('openSpace') + ' · ' + space.name : job.label
    if (enabled) label.onclick = () => focus({ machine: m.id, workspace: space.id })
    details.bind(row, job)
  }

  function card(m: Machine, state: Snapshot, row: HTMLElement, job: Job, waiting: boolean) {
    const number = find<HTMLButtonElement>(row, '.number')
    write(number, '#' + job.ticket)
    number.disabled = !state.graph.edges.length && !state.projected
    number.title = number.disabled ? '' : t('backToGraph')
    number.onclick = () => reveal(get(`#graph button[data-ticket="${job.ticket}"]`))
    write(find(row, '.kind'), category(job))
    write(find(row, '.projectName'), job.project_id ? t('byProject', job.project_id) : '')
    write(find(row, '.attempt'), attempt(job))
    jobLink(row, m, job)
    const timer = find(row, '.duration')
    timer.hidden = !job.alive
    timer.dataset.state = waiting ? 'waitingFor' : 'runningFor'
    find<SVGUseElement>(timer, 'use').setAttribute('href', waiting ? '#hourglass' : '#stopwatch')
    resources(row, job)
    indicators(row, state, job.ticket)
    const step = renderHuman(row, state, job, !waiting)
    write(find(row, '.humanImpact'), step?.detail ?? '')
    dependency(row, state, job, waiting)
    priorityButton(row, m, job, waiting, edit, choices)
    owners(find(row, '.owner'), m, job)
  }

  function missing(m: Machine, state: Snapshot) {
    const list = jobs(state).filter(j => !j.alive)
    get('.missing').hidden = !list.length
    write(get('#missingCount'), list.length)
    reconcile(get('#missing'), list, j => String(j.ticket),
      () => template.content.firstElementChild!.cloneNode(true) as HTMLElement,
      (row, job) => card(m, state, row, job, false))
  }

  function workers(m: Machine, state: Snapshot) {
    write(get('#workerCount'), m.workers.length)
    write(get('#workersError'), m.workersError || (m.workers.length ? '' : t('noneAssigned')))
    reconcile(get('#workers'), m.workers, w => w.dispatchId, () => doc.createElement('div'), (row, w) => {
      row.tabIndex = -1
      row.title = [w.agent, w.taskId, w.path, w.branch].filter(Boolean).join('\n')
      row.replaceChildren()
      workerLink(row, w, agent(w) + ' · ' + short(w.path))
      const details = doc.createElement('code')
      details.textContent = w.dispatchId
      row.append(details)
      if (m.workers.filter(other => other.path === w.path).length > 1) row.append(' · ' + t('shared'))
      for (const j of jobs(state).filter(j => assignments(m, j).includes(w))) {
        button(row, '#' + j.ticket, () => jump(j.ticket)).className = 'backlink'
      }
    })
  }

  function draw(m: Machine, s: Snapshot) {
    choices = levels(m.priorityLevels)
    const alerts = get('#problems')
    alerts.replaceChildren()
    for (const p of splitProblems(s.problems).errors) {
      button(alerts, problem(p), () => jump(p.tickets[0])).className = 'cycle'
    }
    details.sync(m.id, jobs(s))
    drawTime(s, !connected(m), (row, job, waiting) => card(m, s, row, job, waiting))
    missing(m, s)
    workers(m, s)
    showGraph(m.id, s, choices)
  }

  function redraw(m: Machine, s: Snapshot) {
    const anchor = main.scrollTop > 0 && [...main.querySelectorAll('article')].find(row =>
      row.getBoundingClientRect().bottom > main.offsetTop)
    const before = anchor && anchor.getBoundingClientRect().top
    draw(m, s)
    if (visibleHost !== m.id) main.scrollTop = 0
    else if (anchor && anchor.isConnected && typeof before === 'number') main.scrollTop += anchor.getBoundingClientRect().top - before
    visibleHost = m.id
  }

  function tick() {
    if (!current?.snapshot) return
    const sample = clock(current)!
    const s = current.snapshot
    drawTime({ ...s, status: { ...s.status, sampled_at: sample } }, !connected(current))
    for (const j of jobs(s)) {
      const row = get(`#overview article[data-key="${j.ticket}"]`)
      const time = find(row, 'time')
      const timer = time.parentElement!
      compareTime(row, j, sample, timer.dataset.state === 'runningFor')
      write(find(row, '.editEstimate'), editCaption(j, row))
      const value = j.alive ? age(sample, j.since) : '—'
      write(time, value)
      timer.title = time.title = t(timer.dataset.state === 'waitingFor' ? 'waitingFor' : 'runningFor', value)
      time.setAttribute('aria-label', time.title)
    }
  }

  function render(m: Machine) {
    current = m
    connection(doc, m)
    main.hidden = get('#status').hidden = !m.snapshot
    if (!m.snapshot) return
    const s = { ...m.snapshot, problems: visibleProblems(m) }
    const identity = jobs(s).map(({ progress: _p, history_seconds: _h, estimate_seconds: _e, elapsed_seconds: _age,
      overdue_seconds: _extra, timing_alert: _alert,
      cpu_percent: _cpu, ...j }) => j)
    const key = JSON.stringify([lang(), m.id, m.error, m.priorityLevels, identity, s.jobs.running.length,
      s.graph, s.projected, s.problems, s.reviews, jobs(s).map(job => upcomingStart(s, job)), m.worktrees, m.workers, m.spaces,
      m.workersError, s.status.paused, s.status.pause_reason])
    if (previous !== key) {
      redraw(m, s)
      previous = key
    }
    capacity(doc, m)
    for (const j of jobs(s)) {
      const row = get(`#overview article[data-key="${j.ticket}"]`)
      const time = find<HTMLButtonElement>(row, '.editEstimate')
      time.disabled = !connected(m)
      time.hidden = !j.alive
      time.onclick = () => estimate(m, j, find<HTMLElement>(row, '.jobDetails'))
      progress(row, j)
      measured(row, j)
    }
    tick()
  }
  return Object.assign(render, { tick, jump })
}

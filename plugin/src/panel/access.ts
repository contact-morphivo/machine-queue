import { t } from '../messages.ts'
import { levels, priorityInfo, type Level } from '../levels.ts'
import type { AccessNotes, Job, Snapshot } from '../protocol.ts'
import { humanStep } from '../assignments.ts'
import { find, write } from './dom.ts'
import { clockTime, title } from './labels.ts'

// Some providers report ticket numbers as decimal strings. Other entries are not tickets.
const ticket = (n: unknown) => (Number.isSafeInteger(n) && (n as number) > 0) || (typeof n === 'string' && /^[1-9]\d*$/.test(n))
const ticketList = (items?: unknown[]) => (Array.isArray(items) ? items : []).filter(ticket).map(n => '#' + n).join(', ')
const remote = (value?: string) => typeof value === 'string' && value.trim() ? value : ''

/** One line about light work and explicit exclusivity, for the job card and the history. */
export function accessNote(job: AccessNotes) {
  const reason = remote(job.exclusive_reason)
  const declined = remote(job.light_declined)
  const beside = ticketList(job.overlapped)
  const visitors = ticketList(job.light_overlap)
  return [reason && t('exclusiveBecause', reason),
    job.light === true && t(job.light_converted === true ? 'lightConverted' : 'lightRuns'),
    declined && t('lightDeclined', declined),
    beside && t('ranBeside', beside),
    visitors && t('lightBeside', visitors)].filter(Boolean).join(' · ')
}

function accessMode(job: Job) {
  if (job.light === true && job.light_converted !== true) return { icon: '#group', label: t('lightMode'), help: t('lightHelp') }
  if (job.manual && job.exclusive) {
    const label = t('manualPause') + ' · ' + t('exclusive')
    return { icon: '#lock', label, help: t('holdsAll') }
  }
  if (job.exclusive == null) return { icon: '#unknownAccess', label: t('unknownAccess'), help: t('unknownAccess') }
  if (job.exclusive) return { icon: '#lock', label: t('exclusive'), help: t('exclusiveHelp') }
  return { icon: '#group', label: t('sharedMode'), help: t('sharedHelp') }
}

export function upcomingStart(state: Snapshot, job: Job) {
  const start = job.estimated_start
  if (state.status.paused || state.status.relative_after?.length || job.retry_state === 'waiting') return
  if (start && Number.isSafeInteger(start) && start >= state.status.sampled_at) return start
}

export function renderHuman(root: HTMLElement, state: Snapshot, job: Job, running: boolean) {
  const step = humanStep(state, job, running)
  const flag = find(root, '.humanFlag')
  flag.hidden = !step
  if (!step) {
    flag.removeAttribute('title')
    flag.removeAttribute('aria-label')
    return
  }
  const start = upcomingStart(state, job)
  const caption = !step.planned ? t('needsYou') : start ? t('manualAt', clockTime(start)) : t('manualPlanned')
  flag.title = caption + ' · ' + step.question
  flag.setAttribute('aria-label', flag.title)
  if (!flag.firstElementChild) {
    const template = find<HTMLTemplateElement>(root.ownerDocument, '#humanIcon')
    flag.append(template.content.cloneNode(true))
  }
  const mark = find<SVGUseElement>(flag, 'use')
  const icon = step.planned ? '#plannedPerson' : '#person'
  if (mark.getAttribute('href') !== icon) mark.setAttribute('href', icon)
  return { caption, title: flag.title, detail: step.question + ' ' + step.impact }
}

type Chart = { label: string; running: boolean; state: Snapshot; choices?: Level[] }

export function renderAccess(node: HTMLElement, job: Job, chart?: Chart) {
  if (!node.firstElementChild) {
    const template = find<HTMLTemplateElement>(node.ownerDocument, '#access')
    node.append(template.content.cloneNode(true))
  }
  const { icon, label, help } = accessMode(job)
  const symbol = find<SVGUseElement>(node, 'use')
  if (symbol.getAttribute('href') !== icon) symbol.setAttribute('href', icon)
  write(find(node, 'span'), chart ? chart.label : label)
  if (!chart) {
    node.title = help
    return
  }
  const step = renderHuman(node, chart.state, job, chart.running)
  const priority = priorityInfo(chart.choices ?? levels(), job.priority, job)
  node.dataset.priority = priority.code
  node.dataset.points = job.priority === 0 ? String(job.priority) : priority.code
  node.title = [title(job), label, step?.title, priority.title].filter(Boolean).join(' · ')
  node.setAttribute('aria-label', node.title + ' · ' + t(chart.running ? 'running' : 'waiting'))
  return step?.caption
}

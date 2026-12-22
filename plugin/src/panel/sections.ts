import type { Entry, Focus, Machine, Review, Seen } from '../protocol.ts'
import { requests, reviewTarget } from '../assignments.ts'
import { lang, t } from '../messages.ts'
import { second } from '../constants.ts'
import { button, find, reconcile, write } from './dom.ts'
import { age } from './labels.ts'
import { accessNote } from './access.ts'
import { historySummary } from './activity.ts'

const tabs = { showQueue: '#overview', showReviews: '#reviewPane', showHistory: '#past' }
const span = (value?: number | null) => value ? age(value, 0) : '—'
const stamp = (value: number) => new Date(value * second).toLocaleString(lang(), { dateStyle: 'short', timeStyle: 'short' })

function line(root: HTMLElement, tag: string, value: string, style = '') {
  const node = root.ownerDocument.createElement(tag)
  node.className = style
  write(node, value)
  root.append(node)
  return node
}

function jobText(node: HTMLElement, job: Entry | Seen) {
  line(node, 'strong', job.display_name || job.label).title = job.label
  if (job.description) line(node, 'p', job.description, 'jobDescription')
}

function past(node: HTMLElement, job: Entry) {
  node.replaceChildren()
  const row = line(node, 'div', '', 'line')
  const color = { succeeded: 'active', failed: 'cycle', cancelled: 'pending', unconfirmed: 'pending' }
  line(row, 'span', '#' + job.ticket + ' · ' + t(job.outcome), 'outcome ' + color[job.outcome])
  line(row, 'time', stamp(job.ended_at))
  jobText(node, job)
  line(node, 'p', t('recordedTime', age(job.wait_seconds, 0), age(job.runtime_seconds, 0)))
  line(node, 'p', t('estimatesThenNow', span(job.initial_seconds), span(job.estimate_seconds)))
  if (typeof job.within_initial_estimate === 'boolean' && job.initial_uncertainty_seconds != null && job.attempt_runtime_seconds != null) {
    line(node, 'p', t('attemptRange', age(job.attempt_runtime_seconds, 0), job.initial_uncertainty_seconds,
      t(job.within_initial_estimate ? 'hit' : 'miss')))
  }
  if (job.initial_seconds) {
    const delta = job.runtime_seconds - job.initial_seconds
    const sign = delta < 0 ? '−' : '+'
    line(node, 'p', t('variance', sign + age(Math.abs(delta), 0)))
  }
  const access = accessNote(job)
  if (access) line(node, 'p', access)
  line(node, 'p', [job.project_id, job.dispatchId, t('attempts', job.attempt),
    job.exit_code != null && t('exitCode', job.exit_code)].filter(Boolean).join(' · '))
}

function seen(node: HTMLElement, job: Seen) {
  node.replaceChildren()
  line(node, 'p', '#' + job.ticket + ' · ' + t('lastObserved', stamp(job.last_seen)))
  jobText(node, job)
  const elapsed = t('ranAtLeast', age(job.last_seen, job.since))
  const estimate = job.estimate_seconds && t('plan', span(job.estimate_seconds))
  line(node, 'p', [elapsed, estimate].filter(Boolean).join(' · '))
}

function historyList(root: HTMLElement, host: Machine, create: () => HTMLElement) {
  const entries = host.snapshot?.history
  if (entries) {
    reconcile(root, entries, row => row.id, create, past)
    if (!entries.length) line(root, 'p', t('noHistory'))
    return
  }
  const records = host.snapshot?.observed ?? []
  reconcile(root, records, row => row.id, create, seen)
  root.prepend(line(root, 'p', t(records.length ? 'observedHistory' : 'waitingHistory')))
}

type Request = { machine: Machine; item: Review }
type Navigate = (target: Focus) => void
type Jump = (id: string, ticket: number) => void
function review(node: HTMLElement, { machine, item }: Request, navigate?: Navigate, jump?: Jump) {
  const { id, requester, question, impact, dispatchId } = item
  node.replaceChildren()
  line(node, 'p', [machine.name, machine.error && t('last'), requester].filter(Boolean).join(' · ')).title = dispatchId ?? ''
  line(node, 'strong', question)
  line(node, 'p', impact)
  const ticket = item.ticket
  if (jump && ticket && machine.snapshot?.jobs.running.some(job => job.ticket === ticket)) {
    button(node, t('jump') + ' #' + ticket, () => jump(machine.id, ticket)).className = 'showTicket'
  }
  const space = reviewTarget(machine, dispatchId, item.ticket)
  if (!space) return line(node, 'p', t('noWorkerLink'), 'hint')
  if (!navigate) return line(node, 'p', t('pickSidebar', space.name, space.badge || machine.name), 'hint')
  const caption = space.badge ? t('findSpace', space.name) : t('openWorker', space.name) + ' ↗'
  const link = button(node, caption,
    () => navigate({ machine: machine.id, workspace: space.id, reviewId: id }))
  link.className = 'openWorker'
  link.title = space.badge ? t('pickSidebar', space.name, space.badge) : t('replyInOrca')
  if (machine.workers.filter(w => w.path === space.path).length > 1) line(node, 'p', t('chooseChat', requester), 'hint')
}

export function sections(doc: Document, navigate?: Navigate, jump?: Jump) {
  const history = find(doc, '#historyList')
  const summary = historySummary(find(doc, '#historyStats'))
  const inbox = find(doc, '#inbox')
  const badge = find(doc, '#showReviews')
  const newCard = () => doc.createElement('article')
  let previous = ''
  for (const id of Object.keys(tabs)) {
    find(doc, '#' + id).onclick = () => {
      for (const prompt of doc.querySelectorAll<HTMLElement>('.endCheck:not([hidden])')) prompt.hidden = true
      for (const [tab, pane] of Object.entries(tabs)) {
        find(doc, '#' + tab).setAttribute('aria-pressed', String(tab === id))
        find(doc, pane).hidden = tab !== id
      }
      find(doc, 'main').scrollTop = 0
    }
  }
  return (host: Machine, machines: Machine[]) => {
    summary(host.snapshot)
    const entries = host.snapshot?.history
    const scope = machines.map(machine => ({ machine, items: requests(machine) }))
    const key = JSON.stringify([lang(), host.id, entries, host.snapshot?.observed,
      scope.map(({ machine: m, items }) => [m.id, m.name, m.error, m.workers, m.spaces, items])])
    if (key === previous) return
    previous = key
    const pending = scope.flatMap(({ machine, items }) => items.map(item => ({ machine, item })))
    if (pending.length) badge.dataset.problems = String(pending.length)
    else delete badge.dataset.problems
    find(doc, '#sections').hidden = false
    historyList(history, host, newCard)
    reconcile(inbox, pending, ({ machine, item }) => machine.id + '/' + item.id, newCard,
      (row, item) => review(row, item, navigate, jump))
    if (!pending.length) line(inbox, 'p', t('noReviews'))
  }
}

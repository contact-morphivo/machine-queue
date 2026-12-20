import { t } from '../messages.ts'
import type { Job } from '../protocol.ts'
import { find } from './dom.ts'

// Tickets are local to a host. A job can move between DOM lists while the user is reading.
export function disclosures() {
  const machines = new Map<string, Pick<Job, 'ticket' | 'pid'>>()
  const cards = new Map<number, (expanded: boolean) => void>()
  let host = ''
  let graph: (ticket?: number) => void
  const current = () => machines.get(host)?.ticket

  function sync(id: string, jobs: Job[]) {
    host = id
    cards.clear()
    const choice = machines.get(id)
    if (choice && !jobs.some(job => job.ticket === choice.ticket && job.pid === choice.pid)) machines.delete(id)
  }

  function choose(anchor: HTMLElement, job?: Job) {
    // The expanded row can be above the graph or another clicked row.
    const main = anchor.closest('main')!
    const top = anchor.getBoundingClientRect().top
    const previous = current()
    if (job && previous !== job.ticket) machines.set(host, { ticket: job.ticket, pid: job.pid })
    else machines.delete(host)
    const next = current()
    for (const [ticket, show] of cards) {
      if (ticket === previous || ticket === next) show(ticket === next)
    }
    graph(next)
    main.scrollTop += anchor.getBoundingClientRect().top - top
  }

  function observe(render: typeof graph) {
    graph = render
    graph(current())
  }

  function bind(row: HTMLElement, job: Job) {
    const toggle = find<HTMLButtonElement>(row, '.disclosure')
    const details = find(row, '.jobDetails')
    const label = find(row, '.label')
    const linked = label.classList.contains('linked')
    const body = find(row, '.jobBody')
    const region = job.alive ? body : details
    region.id = 'job-details-' + job.ticket
    toggle.setAttribute('aria-controls', region.id)
    if (linked) {
      label.removeAttribute('aria-expanded')
      label.removeAttribute('aria-controls')
    } else {
      label.setAttribute('aria-controls', region.id)
      label.onclick = () => toggle.click()
    }
    function show(expanded: boolean) {
      body.hidden = job.alive && !expanded
      details.hidden = !expanded
      if (!job.alive) {
        toggle.title = t(expanded ? 'collapseJob' : 'expandJob', job.ticket)
        toggle.setAttribute('aria-label', toggle.title)
      }
      toggle.setAttribute('aria-expanded', String(expanded))
      if (!linked) label.setAttribute('aria-expanded', String(expanded))
      if (!expanded) {
        find(row, '.endCheck').hidden = true
        find(row, '.helpText').hidden = true
        find(row, '.help').setAttribute('aria-expanded', 'false')
      }
    }
    cards.set(job.ticket, show)
    show(current() === job.ticket)
    toggle.onclick = () => choose(row, job)
    row.onclick = event => {
      if ((event.target as Element).closest('button, form, select, input, .jobDetails')) return
      if (!row.ownerDocument.getSelection()?.toString()) toggle.click()
    }
  }

  return { sync, bind, current, observe, choose }
}

export type TicketSelection = ReturnType<typeof disclosures>

import type { Edge, Job, Snapshot } from '../protocol.ts'
import type { Level } from '../levels.ts'
import type { TicketSelection } from './details.ts'
import { button, find } from './dom.ts'
import { category, edgeReason } from './labels.ts'
import { renderAccess } from './access.ts'
import { t } from '../messages.ts'
import { grouped, groupNumber } from './groups.ts'

// A folded graph keeps the tickets readable in a narrow sidebar. Longer links
// run in outer lanes, independent groups reuse the space between them.
const geometry = { row: 34, lane: 13, turn: 6, pad: 12, arrow: 4, offset: 5 }
const svg = 'http://www.w3.org/2000/svg'

export function graphSize(doc: Document) {
  const grip = find(doc, '#grip')
  const root = find(doc, '#graph')
  const fit = find(doc, '#graphFit')
  const sizes = new Map<string, number>()
  const minimum = geometry.row * 2
  let host = ''
  let full = 0
  let current = 0
  let drag: { id: number; top: number } | undefined

  function paint() {
    current = Math.min(full, sizes.get(host) ?? full)
    fit.hidden = current === full
    grip.hidden = full <= minimum
    root.style.maxHeight = fit.hidden ? '' : current + 'px'
    grip.setAttribute('aria-valuemin', String(Math.min(full, minimum)))
    grip.setAttribute('aria-valuemax', String(full))
    grip.setAttribute('aria-valuenow', String(current))
  }
  function resize(value: number) {
    if (value >= full) {
      sizes.delete(host)
      root.scrollTop = 0
    } else sizes.set(host, Math.max(minimum, value))
    paint()
  }
  grip.onpointerdown = event => {
    if (event.button !== 0) return
    drag = { id: event.pointerId, top: event.clientY - current }
    grip.setPointerCapture?.(event.pointerId)
    event.preventDefault()
  }
  grip.onpointermove = event => {
    if (drag?.id === event.pointerId) resize(Math.round(event.clientY - drag.top))
  }
  grip.onpointerup = grip.onlostpointercapture = grip.onpointercancel = () => { drag = undefined }
  grip.onkeydown = event => {
    const values: Record<string, number> = {
      ArrowUp: current - geometry.row, ArrowDown: current + geometry.row, Home: minimum, End: full
    }
    if (!Object.hasOwn(values, event.key)) return
    event.preventDefault()
    resize(values[event.key])
  }
  grip.ondblclick = fit.onclick = () => resize(full)
  return (id: string, count: number) => {
    if (host !== id) { root.scrollTop = 0; drag = undefined }
    host = id
    full = count * geometry.row
    paint()
  }
}

export function routes(tickets: number[], edges: Edge[], cycles: number[][]) {
  const index = new Map(tickets.map((ticket, i) => [ticket, i]))
  const links = edges.filter(e => index.has(e.from) && index.has(e.to)).map(edge => {
    const from = index.get(edge.from)!
    const to = index.get(edge.to)!
    const danger = cycles.some(path => path.some((n, i) => n === edge.from && path[i + 1] === edge.to))
    return { from, to, edge, danger, first: Math.min(from, to), last: Math.max(from, to) }
  })
  const lanes: typeof links[] = []
  return links.sort((a, b) => a.last - a.first - (b.last - b.first)).map(link => {
    let lane = lanes.findIndex(items => items.every(other => link.first > other.last || link.last < other.first))
    if (lane < 0) lane = lanes.push([]) - 1
    lanes[lane].push(link)
    return { ...link, lane }
  })
}

function arrow(canvas: SVGSVGElement, link: ReturnType<typeof routes>[number], state: Snapshot) {
  const { row, lane, turn, pad, arrow: size, offset } = geometry
  const path = canvas.ownerDocument.createElementNS(svg, 'path')
  const x = pad + turn + lane * link.lane
  const middle = (index: number) => index * row + row / 2
  const y = middle(link.from) + offset
  const end = middle(link.to) - offset
  const bend = Math.sign(end - y) * turn
  path.setAttribute('d', `M0 ${y}H${x-turn}Q${x} ${y} ${x} ${y+bend}V${end-bend}Q${x} ${end} ${x-turn} ${end}H0`)
  if (link.edge.kind !== 'logiczna') path.setAttribute('stroke-dasharray', '4 3')
  const tip = canvas.ownerDocument.createElementNS(svg, 'path')
  tip.setAttribute('d', `M${size} ${end - size}L0 ${end}l${size} ${size}`)
  const group = canvas.ownerDocument.createElementNS(svg, 'g')
  if (link.edge.kind === 'logiczna') group.classList.add('logical')
  if (link.danger) group.classList.add('cycle')
  const description = canvas.ownerDocument.createElementNS(svg, 'title')
  description.textContent = `#${link.edge.from} → #${link.edge.to} · ${edgeReason(link.edge, state)}`
  group.append(description, path, tip)
  canvas.append(group)
}

function inspect(root: HTMLElement, links: ReturnType<typeof routes>, jobs: Job[], jump: (ticket: number) => void,
    selection: TicketSelection) {
  const all = root.classList.contains('allLinks')
  const info = root.ownerDocument.getElementById('links')!
  const nodes = [...root.querySelectorAll('button')]
  const paths = [...root.querySelectorAll('g')]
  function highlight(ticket?: number) {
    const direct = new Set([ticket])
    const forward: number[] = []
    const incoming: number[] = []
    links.forEach(({ edge }, i) => {
      const match = edge.from === ticket || edge.to === ticket
      paths[i].setAttribute('visibility', all || match ? 'visible' : 'hidden')
      paths[i].classList.toggle('dim', ticket !== undefined && !match)
      paths[i].classList.toggle('lit', match)
      if (!match) return
      direct.add(edge.from)
      direct.add(edge.to)
      if (edge.from === ticket) forward.push(edge.to)
      if (edge.to === ticket) incoming.push(edge.from)
    })
    nodes.forEach((node, i) => {
      node.classList.toggle('dim', ticket !== undefined && !direct.has(jobs[i].ticket))
    })
    return { forward, incoming }
  }

  selection.observe(ticket => {
    const { forward, incoming } = highlight(ticket)
    nodes.forEach((node, i) => node.setAttribute('aria-pressed', String(jobs[i].ticket === ticket)))
    info.hidden = ticket === undefined
    info.replaceChildren()
    if (ticket === undefined) return
    button(info, t('jump') + ' #' + ticket, () => jump(ticket)).className = 'jump'
    const clear = button(info, '×', () => selection.choose(root))
    clear.className = 'clear'
    clear.title = t('clearSelection')
    clear.setAttribute('aria-label', clear.title)
    clear.setAttribute('aria-keyshortcuts', 'Escape')
    const byTicket = new Map(jobs.map(job => [job.ticket, job]))
    for (const [direction, rows] of [['needs', forward], ['neededBy', incoming]] as const) {
      if (!rows.length) continue
      const group = info.ownerDocument.createElement('span')
      const label = root.classList.contains('forecast') ? (direction === 'needs' ? 'after' : 'before') : direction
      group.append(t(label) + ' ')
      for (const n of rows) button(group, '#' + n, () => selection.choose(root, byTicket.get(n))).className = 'related'
      info.append(group)
    }
  })

  nodes.forEach((node, index) => {
    node.onclick = () => selection.choose(root, jobs[index])
    node.onmouseenter = node.onfocus = () => highlight(selection.current() ?? jobs[index].ticket)
    node.onblur = () => highlight(selection.current())
  })
  root.onmouseleave = () => highlight(selection.current())
}

export function drawGraph(root: HTMLElement, state: Snapshot, jump: (ticket: number) => void,
                          selection: TicketSelection, choices?: Level[]) {
  const { jobs, graph } = state
  const jobsByRow = [...jobs.running, ...jobs.waiting]
  const links = routes(jobsByRow.map(j => j.ticket), graph.edges, graph.cycles)
  // The selected row is the common endpoint. Use one trunk per kind so a
  // long queue never squeezes the labels or shifts them as the pointer moves.
  if (!root.classList.contains('allLinks')) {
    for (const link of links) link.lane = link.edge.kind === 'logiczna' ? 1 : 0
  }
  const cyclic = new Set(graph.cycles.flat())
  const doc = root.ownerDocument
  const nodes = doc.createElement('div')
  const canvas = doc.createElementNS(svg, 'svg')
  const { row, lane, pad } = geometry
  canvas.setAttribute('width', String(pad * 2 + lane * Math.max(0, ...links.map(l => l.lane))))
  canvas.setAttribute('height', String(row * jobsByRow.length))
  nodes.style.gridAutoRows = row + 'px'
  jobsByRow.forEach((job, i) => {
    const group = root.classList.contains('forecast') && groupNumber(state, job.ticket)
    const prefix = group ? group + '.   ' : ''
    const label = prefix + '#' + job.ticket
    const node = button(nodes, '', () => {})
    const waiting = i >= jobs.running.length
    node.dataset.ticket = String(job.ticket)
    node.className = cyclic.has(job.ticket) ? 'cycle' : waiting ? 'pending' : 'active'
    renderAccess(node, job, { label, running: !waiting, state, choices })
    const kind = doc.createElement('span')
    kind.className = 'graphKind'
    kind.textContent = '   ' + category(job)
    node.append(kind)
    node.dataset.caption = job.display_name || job.label
  })
  for (const link of links) arrow(canvas, link, state)
  root.replaceChildren(nodes, canvas)
  inspect(root, links, jobsByRow, jump, selection)
}

export function graphPanel(doc: Document, jump: (ticket: number) => void, selection: TicketSelection) {
  const size = graphSize(doc)
  const root = find(doc, '#graph')
  const future = find(doc, '#future')
  const actual = find(doc, '#actual')
  const all = find(doc, '#allLinks')
  const preferences = new Map<string, boolean>()
  const expanded = new Set<string>()
  let host = ''
  const overview = find(doc, '#overview')
  // A refresh or following a related ticket can remove the focused button.
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || overview.hidden || selection.current() === undefined) return
    const target = event.target === doc ? null : event.target as Element
    if (!target?.closest('dialog, form, input, select, textarea')) selection.choose(target?.closest('article') ?? root)
  })
  return (id: string, state: Snapshot, choices?: Level[]) => {
    const predicted = grouped(state)
    const canProject = predicted !== state
    find(doc, '#dependencies').hidden = !canProject && !state.graph.edges.length
    find(doc, '#graphTabs').hidden = !canProject
    size(id, state.jobs.running.length + state.jobs.waiting.length)
    function paint(show: boolean) {
      future.setAttribute('aria-pressed', String(show))
      actual.setAttribute('aria-pressed', String(!show))
      root.classList.toggle('forecast', show)
      root.classList.toggle('allLinks', expanded.has(id))
      all.setAttribute('aria-pressed', String(expanded.has(id)))
      find(doc, '#projectedLegend').hidden = !show
      const focused = host === id && root.contains(doc.activeElement) && (doc.activeElement as HTMLElement).dataset.ticket
      host = id
      drawGraph(root, show ? predicted : state, jump, selection, choices)
      if (focused) root.querySelector<HTMLButtonElement>(`[data-ticket="${focused}"]`)?.focus({ preventScroll: true })
    }
    future.onclick = () => { preferences.set(id, true); paint(true) }
    actual.onclick = () => { preferences.set(id, false); paint(false) }
    all.onclick = () => {
      if (expanded.has(id)) expanded.delete(id)
      else expanded.add(id)
      paint(root.classList.contains('forecast'))
    }
    paint(canProject && preferences.get(id) !== false)
  }
}

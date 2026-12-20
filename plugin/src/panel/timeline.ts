import type { Job, Snapshot } from '../protocol.ts'
import { levels, type Level } from '../levels.ts'
import { minute, percent, second } from '../constants.ts'
import { t } from '../messages.ts'
import { find, reconcile, write } from './dom.ts'
import { forecast } from './forecast.ts'
import { age, clockTime, title } from './labels.ts'
import { renderAccess } from './access.ts'
import { marginText, rangeText } from './margin.ts'

const units = minute / second
export function duration(seconds: number, precision: 'minute' | 'second' = 'minute') {
  if (seconds < units) return seconds + ' s'
  const remainder = precision === 'second' ? seconds % units : 0
  const minutes = Math.ceil((seconds - remainder) / units)
  const whole = Math.floor(minutes / units)
  const rest = minutes % units
  return [whole && whole + ' ' + t('hour'), rest && rest + ' min', remainder && remainder + ' s']
    .filter(Boolean).join(' ')
}

export function estimateCaption(seconds?: number | null) {
  return seconds ? t('estimate') + ' · ~' + duration(seconds, 'second') : t('addTime')
}

type Model = ReturnType<typeof forecast>
type Row = Model['rows'][number]

// A duration says how long a job may run. Only the host can place it on the schedule.
function scheduleGap(model: Model, { status, graph }: Snapshot) {
  if (!status.mode || status.paused || graph.cycles.length) return ''
  const pending = model.rows.filter(r => !r.running && r.estimate && r.start == null && r.job.estimated_start == null)
  if (!pending.length) return ''
  const note = t('startGap', pending.length)
  const { ticket, mem_gb } = pending[0].job
  const { free_ram_gb, ram_floor_gb } = status
  if (!mem_gb || free_ram_gb == null || ram_floor_gb == null) return note
  return note + '\n' + t('memorySample', ticket, mem_gb, free_ram_gb, ram_floor_gb)
}

function explanation(result: Model, { status, projected }: Snapshot, gap: string) {
  if (status.paused) return t('pausedTime')
  if (result.seconds !== undefined) return t(projected || status.mode ? 'predictedTime' : 'projected')
  const absent = status.missing_estimates
  if (!absent && result.rows.every(r => !r.estimate)) return t('elapsedHelp')
  const tickets = (items: Row[]) => items.map(r => '#' + r.job.ticket).join(', ')
  const beyond = result.rows.filter(r => r.duration !== undefined && r.duration <= 0)
  const late = tickets(beyond.filter(r => r.job.uncertainty_seconds == null || excess(r) > 0))
  const within = tickets(beyond.filter(r => r.job.uncertainty_seconds != null && !excess(r)))
  const missing = tickets(result.rows.filter(r => absent ? absent.includes(r.job.ticket) : !r.estimate))
  return [late && t('overrun') + ' · ' + late, within && t('withinMargin') + ' · ' + within,
    missing && t('unknown') + ' · ' + missing].filter(Boolean).join(' / ') ||
    (gap ? '' : t('blocked'))
}

function heading(model: Model, span: number) {
  if (model.seconds) return t('remaining', duration(model.seconds))
  if (model.relative) return t('relative', duration(model.relative), model.after)
  return t(span ? 'incomplete' : 'elapsed')
}

// The same scale covers elapsed time and the forecast. Never infer a finish
// time from a missing estimate or a known overrun.
function endLabel(model: Model, end: number, extended: boolean) {
  if (extended && !model.after) return t('rangeEnd', clockTime(end))
  if (model.seconds) return t('axisEnd', clockTime(end))
  return t(model.after ? 'axisAfter' : 'knownSpan')
}

function excess(r: Row) {
  return Math.max(0, -(r.duration ?? 0) - (r.job.uncertainty_seconds ?? 0))
}

function band(r: Row, relative: boolean) {
  const margin = r.job.uncertainty_seconds
  if (!margin) return
  const center = r.end ?? (r.running && !relative && r.duration != null && r.duration <= 0 ? r.duration : undefined)
  if (center === undefined) return
  return { low: Math.max(r.running ? -r.elapsed : r.start!, center - margin), high: center + margin }
}

function extent(model: Model) {
  const bands = new Map(model.rows.map(r => [r, band(r, !!model.after)]))
  const center = Math.max(0, ...model.rows.map(r => r.end ?? 0))
  const span = Math.max(center, ...Array.from(bands.values(), b => b?.high ?? 0))
  const past = Math.max(0, ...model.rows.filter(r => !span || r.running).map(r => r.elapsed))
  return { span, past, between: !!(span && past), total: Math.max(1, past + span), bands, extended: span > center }
}

function mark(section: HTMLElement, scale: ReturnType<typeof extent>, offline: boolean) {
  const { span, past, between, total } = scale
  section.classList.toggle('observed', !span)
  section.dataset.now = offline ? '' : between ? 'between' : span ? 'start' : 'end'
  section.style.setProperty('--now-ratio', String(span ? past / total : 1))
}

function axis(section: HTMLElement, model: Model, offline: boolean, sample: number) {
  const scale = extent(model)
  const { span, past } = scale
  const now = t(offline ? 'last' : 'now')
  const origin = model.after ? t('after') + ' ' + model.after : now
  const start = t(span ? 'axisStart' : 'axisFrom', clockTime(sample - past))
  mark(section, scale, offline)
  write(find(section, '#timeHeading'), t('timeline'))
  write(find(section, '#startLabel'), span && !past ? '' : start)
  write(find(section, '#elapsedSpan'), past ? t('ago', age(past, 0)) : '')
  write(find(section, '#cursorLabel'), now)
  write(find(section, '#eta'), heading(model, span))
  write(find(section, '#horizon'), span ? endLabel(model, sample + span, scale.extended) : '')
  write(find(section, '#futureSpan'), span ? '+' + duration(span, scale.extended ? 'second' : 'minute') : '')
  write(find(section, '#conditional'), span && model.after ? t('conditional', model.after) : '')
  return { origin, ...scale }
}

type Axis = ReturnType<typeof axis>

function segment(track: HTMLElement, selector: string, start: number, length: number, scale: Axis) {
  const part = find(track, selector)
  part.hidden = length <= 0
  part.style.left = (start / scale.total * percent) + '%'
  part.style.width = (length / scale.total * percent) + '%'
}

function actual(node: HTMLElement, r: Row, over: number) {
  const detail = find(node, '.actual')
  detail.hidden = !r.running
  if (!r.running) return
  const started = clockTime(r.job.since)
  const info = [t('beganAt', started)]
  const elapsed = age(r.elapsed, 0)
  const original = r.job.initial_seconds
  if (r.estimate) info.push(t('comparison', elapsed, age(r.estimate.seconds, 0)))
  else info.push(t('runningFor', elapsed))
  if (over > 0) info.push(t(r.job.uncertainty_seconds != null ? 'pastMargin' : 'extraTime', '+' + age(over, 0)))
  detail.title = original ? t('firstTime', age(original, 0)) : info.join(' · ')
  detail.classList.toggle('late', over > 0)
  write(detail, info.join(' · '))
}

function bar(node: HTMLElement, r: Row, scale: Axis, description: string) {
  const { span } = scale
  const track = find(node, '.track')
  const elapsed = find(node, '.elapsed')
  const over = excess(r)
  const future = r.start !== undefined && r.end !== undefined
  track.hidden = !future && !r.running
  elapsed.hidden = !track.hidden
  elapsed.title = description
  actual(node, r, over)
  write(elapsed, t(r.running ? 'runningFor' : 'waitingFor', age(r.elapsed, 0)))
  if (!span) elapsed.style.setProperty('--extent', (r.elapsed / scale.total * percent) + '%')
  if (!track.hidden) segments(track, r, scale, over, future, description)
}

function segments(track: HTMLElement, r: Row, scale: Axis, over: number, future: boolean, description: string) {
  const { past, origin } = scale
  const spent = r.running ? r.elapsed : 0
  segment(track, '.spent', past - spent, spent - over, scale)
  segment(track, '.over', past - over, over, scale)
  const start = r.start ?? 0
  segment(track, '.projected', past + start, future ? r.end! - start : 0, scale)
  const range = scale.bands.get(r)
  segment(track, '.band', past + (range?.low ?? 0), range ? range.high - range.low : 0, scale)
  const actualTime = over ? t('overrun') : t('runningFor', age(spent, 0))
  const timing = future ? (start ? '+' + duration(start) : origin) + ' → +' + duration(r.end!) : actualTime
  track.title = [description, timing, rangeText(r.job)].filter(Boolean).join(' · ')
  track.setAttribute('aria-label', track.title)
}

function rangeSummary(section: HTMLElement, scale: Axis, status: Snapshot['status']) {
  const { forecast_min_seconds: min, forecast_max_seconds: max } = status
  const text = min != null && max != null && min !== max && t('queueRange', age(min, 0), age(max, 0))
  const hint = [...scale.bands.values()].some(Boolean) && t('bandHelp')
  write(find(section, '#queueRange'), [text, hint].filter(Boolean).join(' · '))
}

function active(r: Row, paused: boolean) {
  return r.running && !paused && !r.job.held && !r.job.waits_for.length && r.job.retry_state !== 'waiting'
}

type Jump = (ticket: number) => void

function tickets(root: HTMLElement, jobs: Job[], jump: Jump) {
  reconcile(root, jobs, job => String(job.ticket), () => root.ownerDocument.createElement('button'), (node, job) => {
    write(node, '#' + job.ticket)
    node.title = t('jump') + ' ' + title(job)
    node.setAttribute('aria-label', node.title)
    node.onclick = () => jump(job.ticket)
  })
}

function nextStart(section: HTMLElement, { status, jobs }: Snapshot, jump: Jump) {
  const start = status.first_shared_start
  const first = find(section, '#firstShared')
  first.hidden = status.paused || start == null
  const delay = (start ?? 0) - status.sampled_at
  write(find(first, 'span'), delay > 0 ? t('nextShared', duration(delay)) : t('sharedNow'))
  const shared = jobs.waiting.filter(job => !job.exclusive && job.estimated_start === start)
  tickets(find(first, '#nextTickets'), first.hidden ? [] : shared, jump)
}

function availability(section: HTMLElement, state: Snapshot, jump: Jump) {
  nextStart(section, state, jump)
  const { status, jobs } = state
  const { exclusive_seconds: seconds, unknown_exclusive: missing } = status
  const total = seconds ? t('remainingExclusive', duration(seconds)) : t('exclusiveJobs')
  const measured = status.measurement_seconds
  const subset = measured && measured !== seconds && t('measurementTime', duration(measured))
  const groups = status.long_exclusive ?? []
  find(section, '#exclusiveInfo').hidden = !(seconds || missing || groups.length)
  write(find(section, '#exclusiveSummary'), [total, subset, missing && t('missingExclusive', missing)].filter(Boolean).join(' · '))
  write(find(section, '#exclusiveHelp'), seconds ? t('exclusiveSumHelp') : '')
  const live = [...jobs.running, ...jobs.waiting]
  reconcile(find(section, '#longBatch'), groups, group => group.dispatchId, () => {
    const p = section.ownerDocument.createElement('p')
    p.append(section.ownerDocument.createElement('span'), section.ownerDocument.createElement('span'))
    return p
  }, (row, group) => {
    const members = live.filter(job => group.tickets.includes(job.ticket))
    row.hidden = members.length < 2
    write(find(row, 'span'), t('longBatch'))
    tickets(find(row, 'span:last-child'), members, jump)
  })
}

type BindCard = (article: HTMLElement, job: Job, waiting: boolean) => void

function liveCard(template: HTMLTemplateElement, interval: HTMLTemplateElement) {
  const article = template.content.firstElementChild!.cloneNode(true) as HTMLElement
  const head = interval.content.firstElementChild!.cloneNode(true) as HTMLElement
  find(article, '.jobBody').hidden = true
  find(article, '.disclosure').remove()
  // The ticket already has an access icon and a human marker. Keep warnings visible beside its estimate.
  const flags = find(article, '.flags')
  find(flags, '.humanFlag').remove()
  find(head, '.timeCell').prepend(flags)
  article.prepend(head)
  return article
}

export function timeline(doc: Document, jump: Jump, edit: (job: Job, article: HTMLElement) => void,
                         choices: () => Level[] = levels) {
  const interval = find<HTMLTemplateElement>(doc, '#interval')
  const template = find<HTMLTemplateElement>(doc, '#job')
  const section = find(doc, '#timeline')

  // When a waiting job starts, move the entire card, including a draft in its editor.
  const create = (r: Row) => section.querySelector<HTMLElement>(`#waiting article[data-key="${r.job.ticket}"]`) ??
    liveCard(template, interval)

  function update(article: HTMLElement, r: Row, job: Job, s: Snapshot, scale: Axis, disabled: boolean) {
    const node = find(article, '.interval')
    node.className = 'interval ' + (r.running ? 'active' : 'pending')
    node.classList.toggle('live', active(r, disabled || s.status.paused))
    const link = find(node, '.ticket')
    const caption = renderAccess(link, job, { label: '#' + job.ticket, running: r.running, state: s, choices: choices() })
    const prompt = find(node, '.humanTime')
    prompt.hidden = !caption
    write(prompt, caption ?? '')
    link.onclick ??= () => jump(job.ticket)
    const input = find<HTMLButtonElement>(node, '.estimate')
    input.disabled = disabled
    input.onclick = () => edit(job, article)
    input.title = [title(job), estimateCaption(r.estimate?.seconds), marginText(job), rangeText(job), r.estimate?.basis].filter(Boolean).join(' · ')
    input.setAttribute('aria-label', input.title)
    write(find(input, 'span'), r.estimate ? '~' + age(r.estimate.seconds, 0, 'minutes') : t('addTime'))
    write(find(input, 'small'), marginText(job))
    bar(node, r, scale, link.title)
  }

  return (s: Snapshot, disabled = false, bind?: BindCard) => {
    const model = forecast(s)
    const { rows } = model
    section.hidden = !rows.length
    find(doc, '#emptyQueue').hidden = !!(s.jobs.running.length || s.jobs.waiting.length)
    const scale = axis(section, model, disabled, s.status.sampled_at)
    rangeSummary(section, scale, s.status)
    availability(section, s, jump)
    const note = find(section, '#scheduleGap')
    const gap = scheduleGap(model, s)
    note.hidden = !gap
    write(note, gap)
    write(find(section, '#projection'), explanation(model, s, gap))
    for (const group of ['running', 'waiting'] as const) {
      // The forecast determines row order. Keep the current blockers and edit target from the source.
      const source = new Map(s.jobs[group].map(job => [job.ticket, job]))
      const items = rows.filter(r => r.running === (group === 'running'))
      write(find(section, '#' + group + 'Count'), items.length)
      reconcile(find(section, '#' + group), items, r => String(r.job.ticket), create, (article, r) => {
        const job = source.get(r.job.ticket)!
        update(article, r, job, s, scale, disabled)
        bind?.(article, job, !r.running)
      })
    }
  }
}

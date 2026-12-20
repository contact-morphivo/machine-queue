import type { Activity, Entry, Snapshot } from '../protocol.ts'
import { history, hoursPerDay, hour as hourMs, minute, percent, precision, second } from '../constants.ts'
import { median } from '../progress.ts'
import { lang, t } from '../messages.ts'
import { age } from './labels.ts'

const hour = hourMs / second
const day = hoursPerDay * hour
const time = (at: number) => new Date(at * second).toLocaleTimeString(lang(), { hour: '2-digit', minute: '2-digit' })
const count = (n: number) => Number.isSafeInteger(n) && n >= 0

function validAccuracy(row: Activity) {
  const error = row.median_error_percent
  return row.tolerance_percent <= percent && Math.max(row.slower, row.within) <= row.samples &&
    (!row.samples || (error !== null && Number.isFinite(error) && error >= 0))
}

function valid(row?: Activity): row is Activity {
  return !!row && Array.isArray(row.hourly) && row.hourly.length === hoursPerDay &&
    [...row.hourly, row.succeeded, row.failed, row.cancelled, row.unconfirmed, row.retried, row.within,
      row.slower, row.samples, row.sampled_at, row.tolerance_percent].every(count) &&
    row.hourly.reduce((n, k) => n + k, 0) === row.succeeded && row.samples <= row.succeeded &&
    row.retried <= row.succeeded && validAccuracy(row) &&
    (row.median_wait_seconds === null || count(row.median_wait_seconds))
}

function add(root: HTMLElement, tag: string, value: string | number = '', css = '') {
  const item = root.ownerDocument.createElement(tag)
  item.className = css
  item.textContent = String(value)
  root.append(item)
  return item
}

function metrics(root: HTMLElement, pairs: [string, string | number][]) {
  const list = add(root, 'dl')
  for (const [label, value] of pairs) {
    const pair = add(list, 'div')
    add(pair, 'dt', label)
    add(pair, 'dd', value)
  }
}

function trend(root: HTMLElement, a: Activity) {
  const chart = add(root, 'div', '', 'trend')
  chart.setAttribute('role', 'group')
  chart.setAttribute('aria-label', t('perHour'))
  const peak = Math.max(1, ...a.hourly)
  a.hourly.forEach((value, i) => {
    const bar = add(chart, 'span', '', value ? '' : 'idle')
    const start = a.sampled_at - day + i * hour
    bar.style.height = (percent * value / peak) + '%'
    bar.title = t('hourRange', time(start), time(start + hour), value)
    bar.setAttribute('role', 'img')
    bar.setAttribute('aria-label', bar.title)
  })
  const axis = add(root, 'div', '', 'trendAxis')
  add(axis, 'span', t('dayAgo'))
  add(axis, 'span', t('asOf', time(a.sampled_at)))
}

function accuracy(root: HTMLElement, a: Activity) {
  const { interval_hits: hits, interval_samples: size } = a
  const rows: [string, string][] = [[t('deviation'), a.median_error_percent!.toLocaleString(lang()) + '%'],
    [t('onTarget', a.tolerance_percent), t('partOf', a.within, a.samples)]]
  if (size && count(size) && size <= a.samples && hits != null && count(hits) && hits <= size) {
    rows.push([t('intervalRate'), t('rangeScore', Math.round(percent * hits / size), hits, size)])
  }
  metrics(root, rows)
}

function confirmed(root: HTMLElement, a: Activity, partial = false) {
  add(root, 'h2', t('completedDay'))
  if (partial) add(root, 'p', t('limitedResults'))
  const seconds = a.median_wait_seconds
  const wait = seconds === null ? '—' : seconds >= minute / second ? age(seconds, 0) : seconds + ' s'
  metrics(root, [[t('lastHour'), a.hourly.at(-1)!], [t('lastDay'), a.succeeded], [t('medianWait'), wait]])
  trend(root, a)
  const other = (['failed', 'cancelled', 'unconfirmed', 'retried'] as const)
    .filter(k => a[k]).map(k => t(k) + ' ' + a[k])
  if (other.length) add(root, 'p', other.join(' · '))
  if (!a.samples) return add(root, 'p', t('noAccuracy'))
  add(root, 'h2', t('estimateAccuracy'))
  add(root, 'p', t('accuracyHelp', a.samples, a.succeeded))
  accuracy(root, a)
  add(root, 'p', t('overPlan', a.slower, a.samples))
}

// Older providers only return a bounded page. Never add it to a server aggregate.
function pageActivity(rows: Entry[], now: number): Activity {
  const hourly = Array<number>(hoursPerDay).fill(0)
  const outcomes = { succeeded: 0, failed: 0, cancelled: 0, unconfirmed: 0 }
  const waits: number[] = []
  const errors: number[] = []
  const hits: boolean[] = []
  let slower = 0
  let retried = 0
  for (const row of rows) {
    outcomes[row.outcome]++
    if (row.outcome !== 'succeeded') continue
    hourly[hoursPerDay - 1 - Math.floor((now - row.ended_at) / hour)]++
    waits.push(row.wait_seconds)
    if (row.attempt > 1) retried++
    const plan = row.initial_seconds
    if (!plan || !count(plan)) continue
    if (typeof row.within_initial_estimate === 'boolean') hits.push(row.within_initial_estimate)
    if (row.runtime_seconds > plan) slower++
    errors.push(Math.abs(row.runtime_seconds - plan) * percent / plan)
  }
  const tolerance_percent = history.tolerancePercent
  return { ...outcomes, hourly, sampled_at: now, retried, slower, samples: errors.length, tolerance_percent,
    interval_hits: hits.filter(Boolean).length, interval_samples: hits.length,
    within: errors.filter(error => error <= tolerance_percent).length,
    median_error_percent: errors.length ? Math.round(median(errors) * precision) / precision : null,
    median_wait_seconds: waits.length ? Math.round(median(waits)) : null }
}

function limited(root: HTMLElement, s: Snapshot) {
  const now = s.status.sampled_at
  const recent = (at: number) => at <= now && now - at < day
  const finished = s.history?.filter(row => recent(row.ended_at))
  if (finished) {
    if (finished.length) confirmed(root, pageActivity(finished, now), true)
    return
  }
  const seen = (s.observed ?? []).filter(row => recent(row.last_seen))
  if (!seen.length) return
  add(root, 'h2', t('seenWindow', seen.length))
  const planned = seen.filter(r => r.estimate_seconds)
  if (!planned.length) return
  const slower = planned.filter(r => r.last_seen - r.since > r.estimate_seconds!)
  add(root, 'p', slower.length ? t('seenOver', slower.length, planned.length) : t('noneOver'))
}

export function historySummary(root: HTMLElement) {
  let previous = ''
  return (s: Snapshot | null) => {
    const data = s?.status.activity
    const signature = JSON.stringify([lang(), data, s?.history, s?.observed])
    if (signature === previous && valid(data)) return
    previous = signature
    const next = root.ownerDocument.createElement('div')
    if (valid(data)) confirmed(next, data)
    else if (s) limited(next, s)
    if (next.innerHTML !== root.innerHTML) root.replaceChildren(...next.childNodes)
    root.hidden = !root.childElementCount
  }
}

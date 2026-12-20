import { connected, sameMargin, stamp, validMargin, validUncertainty, type Job, type Machine, type Margin,
  type Save } from '../protocol.ts'
import { t } from '../messages.ts'
import { find, write } from './dom.ts'
import { age, editStamp } from './labels.ts'
import { whole } from './setting.ts'

export function marginText(job: Job) {
  if (job.uncertainty_seconds == null) return ''
  return '±' + (job.uncertainty ?? job.uncertainty_seconds + ' s')
}

export function rangeText(job: Job) {
  const { estimate_min_seconds: min, estimate_max_seconds: max } = job
  return min == null || max == null ? '' : t('runtimeRange', age(min, 0), age(max, 0))
}

export function marginEditor(doc: Document) {
  const fields = find(doc, '#marginFields')
  const unit = find<HTMLSelectElement>(fields, '#marginUnit')
  const value = find<HTMLInputElement>(fields, '#marginAmount')
  const refresh = () => {
    value.disabled = unit.value === ''
    value.parentElement!.hidden = value.disabled
  }
  unit.onchange = refresh
  let previous: string | null
  function load(job: Job, defaults?: Margin) {
    fields.hidden = !defaults
    if (!defaults) return
    previous = job.uncertainty ?? null
    unit.value = previous?.slice(-1) ?? ''
    value.value = previous?.slice(0, -1) ?? ''
    write(find(fields, '#marginHelp'), t('marginHelp', defaults.percent, defaults.minimum_seconds))
    refresh()
  }
  function read(seconds: number | null) {
    if (fields.hidden) return {}
    const spec = seconds && unit.value ? value.value.trim() + unit.value : null
    if (validUncertainty(spec)) return { uncertainty: spec, previous_uncertainty: previous }
  }
  return { load, read }
}

function row(template: HTMLTemplateElement, host: Machine, previous: Margin) {
  const box = template.content.firstElementChild!.cloneNode(true) as HTMLFieldSetElement
  const status = host.snapshot!.status
  const pinned = stamp(host.snapshot)
  const [percent, seconds] = box.querySelectorAll('input')
  write(find(box, '.percentLabel'), t('marginPercent'))
  write(find(box, '.floorLabel'), t('marginFloor'))
  percent.value = String(previous.percent)
  seconds.value = String(previous.minimum_seconds)
  percent.disabled = seconds.disabled = !connected(host)
  write(find(box, 'legend'), host.name)
  write(find(box, '.hint'), editStamp(status.uncertainty_author, status.uncertainty_at))
  return { box, host, previous, pinned, read: () => ({ percent: whole(percent), minimum_seconds: whole(seconds) }) }
}

export function marginPreferences(doc: Document, machines: () => Machine[], save?: Save) {
  const template = find<HTMLTemplateElement>(doc, '#marginRow')
  const section = find(doc, '#marginSettings')
  let rows: ReturnType<typeof row>[] = []
  function load() {
    rows = []
    for (const host of machines()) {
      const current = host.snapshot?.status
      if (save && current?.mode && current.uncertainty_defaults) {
        rows.push(row(template, host, current.uncertainty_defaults))
      }
    }
    section.hidden = !rows.length
    find(section, '#marginRows').replaceChildren(...rows.map(r => r.box))
  }
  async function apply() {
    const edits = rows.map(r => ({ r, value: r.read() })).filter(({ r, value }) => !sameMargin(r.previous, value))
    const invalid = edits.find(e => !validMargin(e.value))
    if (invalid) return invalid.r.host.name + ' · ' + t('invalidMargin')
    for (const { r, value } of edits) {
      const change = { ...r.pinned, action: 'uncertainty' as const, previous: r.previous, uncertainty_defaults: value }
      const result = await save!({ machine: r.host.id, change })
      if (!result.ok) return r.host.name + ' · ' + result.message
      // Only retry the unfinished hosts if a later conditional write failed.
      r.previous = value
      r.box.disabled = true
    }
    return ''
  }
  return { load, apply }
}

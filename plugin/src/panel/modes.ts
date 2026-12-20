import { modes, connected, stamp, supportsMode, type Machine, type Mode, type Save } from '../protocol.ts'
import { t } from '../messages.ts'
import { find, reconcile, write } from './dom.ts'
import { editStamp } from './labels.ts'

const label = (mode: Mode) => t(mode === 'priority' ? 'priorityMode' : mode)
const target = (m: Machine) => ({ machine: m.id, name: m.name, pinned: stamp(m.snapshot),
  previous: connected(m) ? m.snapshot?.status.mode : undefined })
type Target = ReturnType<typeof target>

function allows(host: Machine | undefined, mode: Mode) {
  if (!host?.snapshot?.status.mode || !connected(host)) return mode !== 'strict'
  return supportsMode(host.snapshot.status, mode)
}

function options(select: HTMLSelectElement, hosts: Machine[], mixed: boolean, unsupported: boolean) {
  const keys = mixed || unsupported ? ['', ...modes] : [...modes]
  reconcile(select, keys, key => key, () => select.ownerDocument.createElement('option'), (node, key) => {
    const option = node as HTMLOptionElement
    option.value = key
    option.disabled = !key || !hosts.every(host => allows(host, key as Mode))
    const name = key ? label(key as Mode) : t(unsupported ? 'upgrade' : 'mixedModes')
    write(option, key && option.disabled ? t('modeUnavailable', name) : name)
  })
}

function explain(doc: Document, value: string) {
  const note = find(doc, '#modeInfo')
  const text = value === 'priority' ? t('balancedHelp') : value === 'strict' ? t('strictHelp') : ''
  note.hidden = !text
  write(note, text)
}

async function apply(save: Save, row: Target, mode: Mode) {
  const { previous, machine } = row
  if (!previous) return t('skipped')
  if (previous === mode) return t('unchanged')
  try {
    const result = await save({ machine, change: { action: 'mode', mode, previous, ...row.pinned } })
    return result.ok ? t('changed') : result.message
  } catch { return t('uncertain') }
}

export function modeControl(doc: Document, save: Save, done: (note: string) => void) {
  const select = find<HTMLSelectElement>(doc, '#mode')
  const all = find<HTMLInputElement>(doc, '#modeAll')
  const draft = find(doc, '#modeDraft')
  const yes = find<HTMLButtonElement>(doc, '#modeApply')
  const no = find<HTMLButtonElement>(doc, '#modeCancel')
  let host: Machine
  let machines: Machine[]
  let busy = false
  let pending: { mode: Mode; targets: Target[] } | undefined
  const scope = () => all.checked ? machines : [host]
  function capability(m: Machine) {
    const disabled = !m.snapshot?.status.mode
    find(doc, '#modeBar').hidden = !m.snapshot
    const info = find(doc, '#upgradeMode')
    info.hidden = !disabled
    write(info, t('upgradeMode', m.name))
    all.parentElement!.hidden = disabled
    if (disabled) { pending = undefined; all.checked = false }
  }
  function show() {
    const status = host.snapshot?.status
    select.title = all.checked ? '' : editStamp(status?.mode_author, status?.mode_at)
    const values = new Set(scope().map(row => target(row).previous))
    const mixed = values.size > 1
    const unsupported = !status?.mode
    options(select, scope(), mixed, unsupported)
    select.value = pending?.mode ?? (mixed ? '' : status?.mode ?? '')
    explain(doc, select.value)
    yes.disabled = select.disabled = busy || !connected(host) || unsupported
    all.disabled = busy || unsupported
    no.disabled = busy
    draft.hidden = !pending
    if (pending) write(find(doc, '#changeSummary'), t('confirmMode', label(pending.mode),
      pending.targets.map(row => row.name).join(', ')))
  }
  all.onchange = no.onclick = () => { pending = undefined; show() }
  select.onchange = () => {
    if (select.disabled) return
    const mode = select.value as Mode
    pending = modes.includes(mode) && scope().every(m => allows(m, mode)) ? { mode, targets: scope().map(target) } : undefined
    show()
  }
  yes.onclick = async () => {
    if (!pending || yes.disabled) return
    const { targets, mode } = pending
    busy = true
    show()
    const notes = await Promise.all(targets.map(async row => row.name + ' · ' + await apply(save, row, mode)))
    busy = false
    pending = undefined
    show()
    done(notes.join('  /  '))
  }
  return (selected: Machine, rows: Machine[]) => {
    if (host?.id !== selected.id) { pending = undefined; all.checked = false }
    const edit = pending
    if (edit && !edit.targets.every(row => allows(rows.find(m => m.id === row.machine), edit.mode))) pending = undefined
    host = selected
    machines = rows
    capability(selected)
    show()
  }
}

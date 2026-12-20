import { sameHeadroom, validHeadroom, type Headroom, type Machine, type Save } from '../protocol.ts'
import { limits, percent } from '../constants.ts'
import { t } from '../messages.ts'
import { find, write } from './dom.ts'
import { threads } from './cpu.ts'
import { editStamp } from './labels.ts'
import { settingForm, whole } from './setting.ts'

export function headroomControl(doc: Document, save: Save, done: (note: string) => void) {
  const box = find<HTMLDetailsElement>(doc, '#headroom')
  const cpu = find<HTMLInputElement>(box, '#keepCpu')
  const ram = find<HTMLInputElement>(box, '#keepRam')
  const hold = find(box, '#cpuHold')
  const kept = find(box, '#kept')
  const form = settingForm<Headroom>(box, save, done, {
    value: host => host.snapshot?.status.headroom,
    read: () => ({ cpu_percent: whole(cpu), ram_gb: whole(ram) }),
    fill: current => {
      cpu.value = String(current.cpu_percent)
      ram.value = String(current.ram_gb)
    },
    same: sameHeadroom,
    error: next => {
      hold.hidden = next.cpu_percent !== percent
      return validHeadroom(next) ? '' : t('invalidKeep', percent, limits.maxRamGb)
    },
    change: (previous, headroom) => ({ action: 'headroom', headroom, previous })
  })
  return (host: Machine) => {
    const status = host.snapshot?.status
    box.hidden = !status
    kept.title = editStamp(status?.headroom_author, status?.headroom_at)
    const budget = status?.headroom
    if (!budget) hold.hidden = true
    write(kept, budget ? `${budget.cpu_percent}% CPU · ${budget.ram_gb} GB RAM` : t('upgrade'))
    write(find(box, '#keepHelp'), t(budget ? 'keepHelp' : 'upgradeKeep', host.name))
    write(find(box, '#capacityLeft'), budget ? t('capacityLeft', threads(status.queue_cores!), status.ram_floor_gb!) : '')
    form(host)
  }
}

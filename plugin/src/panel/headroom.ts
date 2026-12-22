import { sameBlocks, sameHeadroom, validBlocks, validHeadroom, type Block, type Blocks, type Headroom, type Machine,
  type Save } from '../protocol.ts'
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

const phase = (block?: Block | null) => block ? ' · ' + t(block.phase === 'exclusive' ? 'exclusiveBlockNow' : 'sharedBlockNow') : ''

// The work block durations sit beside the headroom: both shape what the host admits next.
export function blocksControl(doc: Document, save: Save, done: (note: string) => void) {
  const box = find<HTMLDetailsElement>(doc, '#blocks')
  const exclusive = find<HTMLInputElement>(box, '#exclusiveTurn')
  const shared = find<HTMLInputElement>(box, '#sharedTurn')
  const turns = find(box, '#turns')
  const form = settingForm<Blocks>(box, save, done, {
    value: host => host.snapshot?.status.blocks,
    read: () => ({ exclusive_minutes: whole(exclusive), shared_minutes: whole(shared) }),
    fill: current => {
      exclusive.value = String(current.exclusive_minutes)
      shared.value = String(current.shared_minutes)
    },
    same: sameBlocks,
    error: next => validBlocks(next) ? '' : t('invalidTurns', limits.maxIntervalMinutes),
    change: (previous, blocks) => ({ action: 'blocks', blocks, previous })
  })
  return (host: Machine) => {
    const status = host.snapshot?.status
    const set = status?.blocks
    box.hidden = !status
    turns.title = editStamp(status?.blocks_author, status?.blocks_at)
    write(turns, set ? t('turns', set.exclusive_minutes, set.shared_minutes) + phase(status.block) : t('upgrade'))
    write(find(box, '#turnHelp'), t(set ? 'turnHelp' : 'upgradeTurns', host.name))
    form(host)
  }
}

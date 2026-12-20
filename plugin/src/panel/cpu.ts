import { percent } from '../constants.ts'
import { lang, t } from '../messages.ts'
import { connected, type Machine } from '../protocol.ts'

export const percentage = (n: number | undefined) => n === undefined ? '—' : n.toLocaleString(lang()) + '%'

export function threads(logical: number) {
  const plural = new Intl.PluralRules(lang()).select(logical)
  return t(plural === 'one' ? 'thread' : plural === 'few' ? 'fewThreads' : 'threads', logical)
}

export function hostCpu(machine: Machine) {
  const { usage, logical } = machine.snapshot?.status.cpu ?? {}
  const capacity = logical ? threads(logical) : ''
  if (typeof usage !== 'number' || !(usage >= 0 && usage <= percent)) {
    const text = t(logical ? 'noSample' : 'noData')
    return { text, compact: '—', title: [t('noCpu'), capacity].filter(Boolean).join(' · ') }
  }
  const live = connected(machine)
  const value = percentage(usage)
  const text = t(live ? 'cpuTotal' : 'lastCpu', value)
  const title = ['CPU ' + text, t('machineCpu'), capacity].filter(Boolean).join(' · ')
  return { text, compact: live ? value : '—', title }
}

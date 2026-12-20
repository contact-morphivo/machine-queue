import { validPriority, type Job } from './protocol.ts'
import { t } from './messages.ts'

export type Level = { value: number; name: string }

export function levels(input: string = ''): Level[] {
  if (!input.trim()) return [
    { value: -1, name: t('low') }, { value: 0, name: t('normal') }, { value: 1, name: t('high') }
  ]
  const choices: Level[] = []
  for (const part of input.split(',')) {
    const pair = /^(-?\d+)\s*=\s*(.+)$/.exec(part.trim())
    if (!pair) return []
    const value = Number(pair[1])
    const name = pair[2].trim()
    if (!validPriority(value) || choices.some(v => v.value === value || v.name === name)) return []
    choices.push({ value, name })
  }
  return choices
}

type Score = Pick<Job, 'priority_bonus' | 'effective_priority'>

export function priorityInfo(choices: Level[], priority: number | null, score?: Score) {
  if (priority == null) return { code: '—', label: '—', title: t('priorityMissing'), unlisted: false, bonus: '' }
  const name = choices.find(level => level.value === priority)?.name
  const bonus = score?.priority_bonus && score.effective_priority != null ?
    t('priorityScore', priority, score.priority_bonus, score.effective_priority) : ''
  return {
    code: priority === 0 && name ? name : (priority > 0 ? '+' : '') + priority,
    label: name ?? t('unlistedPriority', priority),
    title: [t('basePriority', priority), name, bonus].filter(Boolean).join(' · '), bonus,
    unlisted: !name && choices.length > 0
  }
}

export function label(choices: Level[], priority: number | null) {
  return priorityInfo(choices, priority).label
}

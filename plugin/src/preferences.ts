import { defaultWaitWarning } from './constants.ts'
import { validIntervalMinutes, type WaitWarning } from './protocol.ts'

export type Interval = { minutes: number; at: number }
// A single settings:own value keeps a group of edits together. Older releases
// stored the same values as separate, editable strings in the Orca manifest.
export const preferenceKey = 'queuePreferences'

export function preferences(settings: Record<string, unknown>) {
  const saved = settings[preferenceKey]
  const source = saved && typeof saved === 'object' && !Array.isArray(saved)
    ? saved as Record<string, unknown> : settings
  const interval = source.reminder as Partial<Interval> | undefined
  const reminder = interval && validIntervalMinutes(interval.minutes!) && Number.isSafeInteger(interval.at) && interval.at! > 0
    ? { minutes: interval.minutes!, at: interval.at! } : undefined
  const warning = source.waitWarning as Partial<WaitWarning> | undefined
  const waitWarning = typeof warning?.enabled === 'boolean' && validIntervalMinutes(warning.minutes!)
    ? { enabled: warning.enabled, minutes: warning.minutes! } : { ...defaultWaitWarning }
  return {
    ...(reminder && { reminder }),
    waitWarning,
    priorityLevels: String(source.priorityLevels ?? ''),
    localPort: Number(source.localPort ?? 0),
    peerPort: Number(source.peerPort ?? 0)
  }
}

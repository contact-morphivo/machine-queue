import { second, timeout } from './constants.ts'
import type { Interval } from './preferences.ts'
import { connected, stamp, type Machine, type QueueSource } from './protocol.ts'

// A fresh source read establishes the write route and revision for each host.
// A failed or uncertain write must not become a POST on every poll.
export function synchronizer(source: QueueSource, now = Date.now) {
  const tried = new Map<string, number>()
  async function apply(row: Machine, goal: Interval) {
    const status = row.snapshot?.status
    const previous = status?.reminder_minutes
    if (!connected(row) || !previous || !status?.mode || !source.control) return
    if (previous === goal.minutes) {
      tried.set(row.id, goal.at)
      return
    }
    // Compare ages within each clock. A paired host can be minutes ahead or behind.
    const recent = status.reminder_at != null && (status.sampled_at - status.reminder_at) * second <= now() - goal.at
    if (tried.get(row.id) === goal.at || recent) {
      row.reminderConflict = true
      return
    }
    tried.set(row.id, goal.at)
    const change = { ...stamp(row.snapshot), action: 'reminder' as const, previous, reminder_minutes: goal.minutes }
    try {
      const result = await source.control({ machine: row.id, change }, AbortSignal.timeout(timeout.panel))
      if (!result.ok) row.reminderConflict = true
    } catch { row.reminderConflict = true }
  }
  return async (rows: Machine[], goal?: Interval) => {
    if (goal) await Promise.all(rows.map(row => apply(row, goal)))
  }
}

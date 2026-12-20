import { second } from '../constants.ts'
import { connected, type Machine } from '../protocol.ts'

// Compare two times from the same clock, then interpolate with the browser's monotonic clock.
export function sampleClock(now = () => performance.now()) {
  const anchors = new Map<string, { sample: number; at: number }>()
  return (m: Machine) => {
    const sample = m.snapshot?.status.sampled_at
    if (sample === undefined || !connected(m)) {
      anchors.delete(m.id)
      return sample
    }
    const at = now()
    const previous = anchors.get(m.id)
    if (!previous || previous.sample !== sample) {
      anchors.set(m.id, { sample, at })
      return sample
    }
    return sample + Math.floor(Math.max(0, at - previous.at) / second)
  }
}

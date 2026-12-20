import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { setLanguage } from '../messages.ts'
import { machine } from '../queue.fixture.ts'
import { hostCpu, percentage, threads } from './cpu.ts'

test('only valid host readings become percentages and the logical count is a tooltip', () => {
  setLanguage('en')
  const m = machine()
  const status = m.snapshot!.status
  assert.equal(hostCpu(m).text, 'Unavailable')
  assert.equal(hostCpu({ ...m, snapshot: null }).compact, '—')
  status.cpu = { logical: 1 }
  assert.equal(hostCpu(m).text, 'No sample')
  assert.match(hostCpu(m).title, /1 thread/)
  for (const usage of [NaN, Infinity, -1, 101]) {
    status.cpu.usage = usage
    assert.equal(hostCpu(m).compact, '—')
  }
  status.cpu.usage = 100
  assert.equal(hostCpu(m).text, '100% used')
  assert.equal(hostCpu({ ...m, error: 'Offline' }).text, 'Last 100%')
  setLanguage('pl')
  assert.equal(threads(1), '1 wątek')
  assert.equal(threads(2), '2 wątki')
  assert.equal(threads(20), '20 wątków')
  status.cpu = { logical: 4, usage: 0 }
  assert.equal(hostCpu(m).compact, '0%')
  assert.match(hostCpu(m).title, /4 wątki/)
  assert.equal(percentage(3.2), '3,2%')
  assert.equal(percentage(undefined), '—')
})

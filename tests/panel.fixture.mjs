// Load the real worker and provider in a fresh process. Only the Orca host API is simulated.
import { join } from 'node:path'
import { MachineQueues } from '../plugin/src/provider/source.ts'
import { fakeCli } from '../plugin/src/queue.fixture.ts'
import { mockOrca } from '../plugin/src/worker.fixture.ts'
import activate, { deactivate } from '../plugin/src/worker.ts'
import { stamp } from '../plugin/src/protocol.ts'

const [home, action] = process.argv.slice(2)
const config = { source: 'machine-queue-http', hosts: join(home,'runtime.json'), credential: join(home,'panel.json') }
const run = fakeCli({paired:false})
const source = new MachineQueues(config, () => {}, {run,cpu:async s=>s})
const host = mockOrca()
await activate(host.api, source, run)
try {
  const [m] = await host.read('en')
  if (!m?.snapshot) throw Error(m?.error || 'No queue')
  if (action === 'end-manual') {
    const job = m.snapshot.jobs.running[0]
    if (!job.can_end_manual) throw Error('Expected a running manual window')
    const { ticket, pid, since } = job
    const change = { action, ticket, pid, since, ...stamp(m.snapshot, job) }
    const result = await host.control({ machine: m.id, change })
    if (!result.ok) throw Error(result.message)
  }
  if (action === 'settings') {
    const revision = stamp(m.snapshot)
    const state = m.snapshot.status
    const result = await host.control({ machine: m.id, change: { ...revision, action: 'mode',
      previous: state.mode, mode: 'shortest' } })
    if (!result.ok) throw Error(result.message)
    const change = { action: 'headroom', previous: state.headroom, headroom: { cpu_percent: 50, ram_gb: 1 } }
    if ((await host.control({ machine: m.id, change: { ...change, ...revision } })).ok) {
      throw Error('A stale host configuration was accepted')
    }
    const [fresh] = await host.read()
    const saved = await host.control({ machine: m.id, change: { ...change, ...stamp(fresh.snapshot) } })
    if (!saved.ok) throw Error(saved.message)
  }
  if (action === 'edit') {
    const job = m.snapshot.jobs.waiting[0]
    const initial = stamp(m.snapshot,job)
    const priority = { machine:m.id, ticket:job.ticket, pid:job.pid, since:job.since,
      previous:job.priority, priority:1, ...initial }
    if (!(await host.priority(priority)).ok) throw Error('Priority was refused')
    const time = { action: 'estimate', ticket: job.ticket, pid: job.pid, estimate_seconds: 120,
      previous: job.estimate_seconds, previous_uncertainty: job.uncertainty, uncertainty: '40s' }
    const stale = await host.control({machine:m.id, change:{...initial, ...time}})
    if (stale.ok) throw Error('Stale edit landed')
    const [updated] = await host.read()
    const fresh = stamp(updated.snapshot,updated.snapshot.jobs.waiting[0])
    const result = await host.control({machine:m.id, change:{...fresh, ...time}})
    if (!result.ok) throw Error(result.message)
  }
  console.log(JSON.stringify((await host.read())[0].snapshot))
} finally {
  deactivate()
}

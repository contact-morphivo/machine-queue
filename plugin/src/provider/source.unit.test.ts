import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setLanguage } from '../messages.ts'
setLanguage('pl')
import { MachineQueues } from './source.ts'
import { change, fakeCli, sample, signal, worker } from '../queue.fixture.ts'
import { here, port, project, provingDaemon, there } from './provider.fixture.ts'
import { poll } from '../constants.ts'
import type { Cli } from '../orca.ts'

test('a slow paired reader can collect a newly cached snapshot but never repeats a write or switches transport', async t => {
  const { config } = project(t)
  let now = 0
  const attempts: string[] = []
  let fail = true
  const run = (async (args: string[]) => {
    if (args[1] !== 'dev') return fakeCli({ bridge: true })(args)
    attempts.push(args[4])
    if (fail || args[4] !== 'queue.local') {
      now += poll.panel
      fail = false
      throw Error('unavailable')
    }
    return { result: sample() }
  }) as Cli
  const queues = new MachineQueues(config, assert.fail, { run, now: () => now, cpu: async s => s,
    request: async url => { assert.equal(new URL(String(url)).hostname, '127.0.0.1'); return Response.json(sample()) } })
  t.after(() => queues.close())
  const [peer] = await queues.read(false)
  assert.ok(peer.snapshot)
  await assert.rejects(queues.priority({ ...change, machine: peer.id }, signal))
  assert.deepEqual(attempts, ['queue.local', 'queue.local', 'queue.localPriority'])
})

test('a fast bridge failure or a timeout is reported without a second full wait', async t => {
  const { config } = project(t)
  let attempts = 0
  let now = 0
  const run = (async (args: string[]) => {
    if (args[1] !== 'dev') return fakeCli({ bridge: true })(args)
    if (++attempts > 1) now += 20_000
    throw Error('failure')
  }) as Cli
  const queues = new MachineQueues(config, assert.fail, { run, now: () => now, cpu: async s => s,
    request: async () => Response.json(sample()) })
  t.after(() => queues.close())
  assert.match((await queues.read(false))[0].error!, /Orca/)
  assert.match((await queues.read(false))[0].error!, /20 s/)
  assert.equal(attempts, 2)
})

test('Orca endpoints take precedence, metadata expires independently and changes invalidate the write route', async t => {
  const { config } = project(t)
  const calls: string[][] = []
  const urls: string[] = []
  let now = 0
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state,
    now: () => now, run: fakeCli({ calls }),
    request: async url => { urls.push(String(url)); return Response.json(sample()) }
  })
  t.after(() => queues.close())
  assert.equal(queues.localQueue().constructor.name, 'HttpQueue')
  const [peer, local] = await queues.read(false)
  assert.equal(peer.name, there)
  assert.deepEqual(JSON.parse(JSON.stringify(peer)), peer)
  assert.deepEqual(JSON.parse(JSON.stringify(local)), local)
  assert.equal(local.name, here)
  assert.equal(peer.worktrees[14], worker.path)
  assert.equal(local.id, 'local')
  // A paired runtime without the bridge is read through the local relay, never directly.
  assert.ok(urls.includes(`http://127.0.0.1:${port}/api/peer/snapshot`))
  assert.ok(!urls.some(url => url.includes('peer.test')))
  const scanned = calls.length
  await queues.read(false)
  assert.equal(calls.length, scanned)
  now += poll.inventory
  await queues.read(false)
  assert.equal(calls.length, scanned * 2 - 1)
  assert.equal(calls.filter(row => row[0] === 'diagnostics').length, 1)
  queues.setPorts({ localPort: 1011, peerPort: 1012 })
  assert.equal((await queues.priority({ ...change, machine: peer.id }, signal)).ok, false)
  await queues.read(true)
  assert.ok(urls.includes('http://127.0.0.1:1011/api/snapshot'))
  assert.ok(urls.includes('http://127.0.0.1:1011/api/peer/snapshot'))
  assert.equal(calls.length, scanned * 3 - 2)
})

test('fallback reads the service dashboard and writes only through the local relay to the configured peer', async t => {
  const { config } = project(t)
  const urls: string[] = []
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state,
    run: fakeCli({ paired: false }),
    request: async (url, options) => {
      urls.push(String(url))
      if (String(url).endsWith('/api/machines')) return Response.json([
        { name: here, reachable: true, snapshot: sample() },
        { name: there, host: 'from-data.test', reachable: true, snapshot: sample() },
        { name: 'foreign', host: 'from-data.test', reachable: true, snapshot: sample() }
      ])
      return options?.method === 'POST' ? new Response(null, { status: 204 }) : Response.json(sample())
    }
  })
  t.after(() => queues.close())
  const rows = await queues.read(false)
  assert.deepEqual(rows.map(m => m.name), [there, here])
  assert.equal(urls.length, 1)
  assert.equal((await queues.priority({ ...change, machine: 'foreign' }, signal)).ok, false)
  assert.deepEqual(await queues.priority({ ...change, machine: rows[0].id }, signal), { ok: true })
  assert.deepEqual(urls.slice(1), [`http://127.0.0.1:${port}/api/peer/snapshot`, `http://127.0.0.1:${port}/api/peer/priority`])
})

test('a failed peer never hides the local queue or receives writes', async t => {
  const { config } = project(t)
  const posts: string[] = []
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state,
    run: fakeCli({ fail: 'host name' }), request: async (url, opts) => {
      if (opts?.method === 'POST') posts.push(String(url))
      return String(url).includes('/api/peer/') ? new Response(null, { status: 503 }) : Response.json(sample())
    }
  })
  t.after(() => queues.close())
  const [peer, local] = await queues.read(false)
  assert.equal(peer.snapshot, null)
  assert.ok(peer.error)
  assert.deepEqual(local.snapshot, sample())
  assert.equal((await queues.priority({ ...change, machine: peer.id }, signal)).ok, false)
  assert.deepEqual(posts, [])
})

test('an unresolved host name still reaches the single configured peer through the relay', async t => {
  const { config } = project(t)
  const queues = new MachineQueues(config, assert.fail, { cpu: async s => s,
    run: fakeCli({ fail: 'host name' }), request: async () => Response.json(sample()) })
  t.after(() => queues.close())
  const [peer] = await queues.read(false)
  assert.ok(peer.snapshot, peer.error)
})

test('local data survives missing worker metadata and an offline fallback peer', async t => {
  const { config } = project(t)
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state,
    run: fakeCli({ paired: false, fail: 'worktree list' }),
    request: async () => Response.json([{ name: here, reachable: true, snapshot: sample() },
      { name: there, reachable: false, snapshot: null }])
  })
  t.after(() => queues.close())
  const [peer, local] = await queues.read(false)
  assert.match(peer.error!, /odpowiada/)
  assert.match(local.workersError!, /Orca/)
  assert.deepEqual(local.snapshot, sample())
})

test('the first host diagnostic provides capacity without inventing machine utilization', async t => {
  const { config } = project(t)
  const diagnostics: string[][] = []
  const run = (async (args: string[]) => {
    if (args[0] !== 'diagnostics') return fakeCli()(args)
    diagnostics.push(args)
    return { host: { cpuCoreCount: 16 } }
  }) as Cli
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state, run, request: async () => Response.json(sample())
  })
  t.after(() => queues.close())
  assert.deepEqual((await queues.read(false))[0].snapshot?.status.cpu, { logical: 16 })
  assert.deepEqual((await queues.read(true))[0].snapshot?.status.cpu, { logical: 16 })
  assert.deepEqual(diagnostics, [['diagnostics', 'memory', '--environment', 'peer']])
})

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
test('a standalone worker never leaks its credential to a LAN peer or spawns an old service after restart', async t => {
  const { config, dir } = project(t)
  const credential = join(dir,'panel.json')
  const runtime = { machine:'m', instance:'i', port, machines:{} }
  writeFileSync(config.hosts, JSON.stringify(runtime))
  writeFileSync(credential, JSON.stringify({machine:'m',token:'secret',role:'panel'}))
  let calls = 0
  let offline = false
  const queue = new MachineQueues({ ...config,credential }, assert.fail, {
    cpu: async state => state, run: fakeCli({ bridge: false }),
    request: provingDaemon('secret', async (target, opts) => {
      calls++
      assert.equal(String(target), `http://127.0.0.1:${port}/api/snapshot`)
      const authorization = new Headers(opts?.headers).get('Authorization') ?? ''
      assert.ok(authorization.startsWith('OMQ-Proof id=panel, ') && !authorization.includes('secret'))
      if (offline) throw Error('disconnected')
      return Response.json(sample())
    })
  })
  t.after(() => queue.close())
  queue.setPorts({localPort:6111})
  const [peer,local] = await queue.read(false)
  assert.ok(peer.error)
  assert.ok(local.snapshot)
  assert.equal(calls,1)
  offline = true
  const down = await queue.read(false)
  assert.ok(down[1].error)
  assert.ok(!(await queue.priority({ ...change, machine:'local' },signal)).ok)
  offline = false
  assert.ok((await queue.read(false))[1].snapshot)
  assert.equal(calls,3)
})

test('dispatch reporting is local, opt-in and does not interfere with reads on a rejected write', async t => {
  const { config, dir } = project(t)
  const credential = join(dir,'panel.json')
  const runtime = { machine:'m', instance:'i', port, machines:{} }
  writeFileSync(config.hosts, JSON.stringify(runtime))
  writeFileSync(credential, JSON.stringify({machine:'m',token:'secret',role:'panel'}))
  let calls = 0
  let broken = false
  let unavailable = false
  const host = { ...worker, host:'local', workspace:'workspace', liveness:'live',state:'running' }
  const run = (async (args: string[]) => {
    if (args[0] !== 'orchestration') return fakeCli({paired:false})(args)
    if (unavailable) throw Error('inventory unavailable')
    return { workers:args.includes('active') ? [host] : [{...host,dispatchId:'ctx_e',state:'stopped'}] }
  }) as Cli
  const queues = new MachineQueues({ ...config,credential,monitorDispatches:true }, assert.fail, {
    cpu: async state => state,run,
    request: provingDaemon('secret', async (target, opts) => {
      if (!opts?.body) return Response.json(sample())
      assert.equal(String(target), `http://127.0.0.1:${port}/api/inventory`)
      assert.deepEqual(JSON.parse(String(opts.body)),{active:[worker.dispatchId],ended:['ctx_e']})
      calls++
      if (broken) throw Error('offline')
      return new Response(null,{status:204})
    })
  })
  t.after(() => queues.close())
  assert.ok((await queues.read(true))[0].snapshot)
  broken = true
  assert.ok((await queues.read(true))[0].snapshot)
  unavailable = true
  assert.ok((await queues.read(true))[0].snapshot)
  assert.equal(calls,2)
})

test('a paired runtime named differently from the project still reaches only the one configured peer', async t => {
  const { config } = project(t)
  const urls: string[] = []
  const named = (async (args: string[]) => args.slice(0, 2).join(' ') === 'host name'
    ? { platform: 'other', machineName: 'MacBook' } : fakeCli()(args)) as Cli
  const queues = new MachineQueues(config, assert.fail, { cpu: async s => s, run: named,
    request: async url => { urls.push(String(url)); return Response.json(sample()) } })
  t.after(() => queues.close())
  const [peer] = await queues.read(false)
  assert.equal(peer.name, 'MacBook')
  assert.ok(peer.snapshot, peer.error)
  assert.ok(urls.includes(`http://127.0.0.1:${port}/api/peer/snapshot`))
  assert.ok(!urls.some(url => url.includes('peer.test')))
})

test('a runtime named after an inherited object key is not taken for a configured peer', async t => {
  const { config } = project(t)
  const hosts = JSON.parse(readFileSync(config.hosts, 'utf8'))
  hosts.machines.Linux = { host: 'third.test', fallback: '192.0.2.3' }
  writeFileSync(config.hosts, JSON.stringify(hosts))
  const urls: string[] = []
  const named = (async (args: string[]) => args.slice(0, 2).join(' ') === 'host name'
    ? { platform: 'other', machineName: 'toString' } : fakeCli()(args)) as Cli
  const queues = new MachineQueues(config, assert.fail, { cpu: async s => s, run: named,
    request: async url => { urls.push(String(url)); return Response.json(sample()) } })
  t.after(() => queues.close())
  const [peer] = await queues.read(false)
  assert.equal(peer.name, 'toString')
  assert.equal(peer.snapshot, null)
  assert.ok(!urls.some(url => url.includes('/api/peer/')))
})

// Two Windows runtimes share the platform name. Only the one at the configured peer's address may
// show the relay's data; a runtime without a queue service says so and shows nothing else.
function windowsPair(other: { address: string }, bridged = true): Cli {
  const base = fakeCli({ bridge: bridged })
  const peerEnv = { id: 'peer', name: 'big', preferredEndpointId: 'ws', endpoints: [{ id: 'ws', kind: 'websocket', endpoint: 'ws://peer.test:6768' }] }
  const otherEnv = { id: 'other', name: 'Other', preferredEndpointId: 'ws', endpoints: [{ id: 'ws', kind: 'websocket', endpoint: `ws://${other.address}:6768` }] }
  return (async (args: string[]) => {
    const command = args.slice(0, 2).join(' ')
    const where = args[args.indexOf('--environment') + 1]
    if (command === 'environment list') return { environments: bridged ? [peerEnv, otherEnv] : [otherEnv] }
    if (command === 'plugin list' && where === 'other') return { plugins: [] }
    return base(args)
  }) as Cli
}

test('a second Windows runtime without a queue never shows the configured peer and this computer stays listed', async t => {
  const { config } = project(t)
  const urls: string[] = []
  const queues = new MachineQueues(config, assert.fail, { cpu: async s => s, run: windowsPair({ address: '192.0.2.9' }),
    request: async url => { urls.push(String(url)); return Response.json(sample()) } })
  t.after(() => queues.close())
  const rows = await queues.read(false)
  const byId = Object.fromEntries(rows.map(row => [row.id, row]))
  assert.deepEqual(rows.map(row => row.id).sort(), ['local', 'other', 'peer'])
  assert.ok(byId.peer.snapshot, byId.peer.error)
  assert.equal(byId.other.snapshot, null)
  assert.equal(byId.other.error, 'Brak kolejki na tej maszynie.')
  assert.ok(byId.local.snapshot, byId.local.error)
  assert.notEqual(byId.peer.name, byId.other.name)
  assert.ok(!urls.some(url => url.includes('192.0.2.9')))
})

test('the only paired runtime is relayed only at the configured address, never because it is alone or shares a name', async t => {
  const { config } = project(t)
  const urls: string[] = []
  const elsewhere = new MachineQueues(config, assert.fail, { cpu: async s => s, run: windowsPair({ address: '192.0.2.9' }, false),
    request: async url => { urls.push(String(url)); return Response.json(sample()) } })
  t.after(() => elsewhere.close())
  const [alone] = await elsewhere.read(false)
  assert.equal(alone.id, 'other')
  assert.equal(alone.snapshot, null)
  assert.equal(alone.error, 'Brak kolejki na tej maszynie.')
  assert.ok(!urls.some(url => url.includes('192.0.2.9')))
  const configured = new MachineQueues(config, assert.fail, { cpu: async s => s, run: windowsPair({ address: '192.0.2.1' }, false),
    request: async url => { urls.push(String(url)); return Response.json(sample()) } })
  t.after(() => configured.close())
  const [peer] = await configured.read(false)
  assert.ok(peer.snapshot, peer.error)
  assert.ok(urls.includes(`http://127.0.0.1:${port}/api/peer/snapshot`))
})

test('a peer that moved to a new address stays visible where the service verified its certificate', async t => {
  const { config } = project(t)
  const posts: string[] = []
  let addresses = '192.0.2.7, 192.0.2.9'
  const queues = new MachineQueues(config, assert.fail, { cpu: async s => s, run: windowsPair({ address: '192.0.2.9' }, false),
    request: async (url, options) => {
      if (options?.method === 'POST') {
        posts.push(String(url))
        return new Response(null, { status: 204 })
      }
      return Response.json(sample(), { headers: { 'X-Queue-Peer-Addresses': addresses } })
    } })
  t.after(() => queues.close())
  const [peer] = await queues.read(false)
  assert.ok(peer.snapshot, peer.error)
  assert.deepEqual(await queues.priority({ ...change, machine: 'other' }, signal), { ok: true })
  // Another machine took the address over. The card shows nothing of the peer and writes nothing to it.
  addresses = '192.0.2.99'
  await assert.rejects(queues.priority({ ...change, machine: 'other' }, signal), /Brak kolejki/)
  assert.deepEqual(posts, [`http://127.0.0.1:${port}/api/peer/priority`])
  assert.equal((await queues.read(false))[0].snapshot, null)
})

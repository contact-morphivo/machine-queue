import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { cli, discover, inventory, linkJobs, listWorktrees, machineName, openPanel, ownName, remote, type Cli } from './orca.ts'
import { environment, fakeCli, job, sample, signal, stubProgram, worker } from './queue.fixture.ts'

test('the CLI runner parses JSON, checks errors and does not expand shell tokens', async () => {
  const saved = process.env.ORCA_CLI_COMMAND
  process.env.ORCA_CLI_COMMAND = process.execPath
  try {
    const script = 'console.log(JSON.stringify({ok:true,result:process.argv.slice(1)}))'
    assert.deepEqual(await cli(['-e', script, '--', '$HOME *']), ['$HOME *', '--json'])
    await assert.rejects(cli(['-e', 'console.log(JSON.stringify({ok:false,error:{code:"offline"}}))', '--']), /offline/)
  } finally {
    if (saved === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = saved
  }
})

test('the palette launches only the local panel, and paired calls use the intended ID', async () => {
  const calls: string[][] = []
  const run = (async (args: string[]) => { calls.push(args); return { result: sample() } }) as Cli
  await openPanel(run, signal)
  assert.deepEqual(calls[0], ['plugin', 'open', 'local.machine-queue', '--panel', 'queue', '--environment', 'local'])
  assert.deepEqual(await remote(run, 'peer', 'queue.local'), sample())
  assert.deepEqual(calls[1].slice(-2), ['--environment', 'peer'])
  await remote(run, 'other', 'queue.localPriority', { ticket: 42 })
  assert.ok(Number(calls[2][calls[2].indexOf('--timeout-ms') + 1]) > 30000)
  assert.deepEqual(calls[2].slice(-4), ['--environment', 'other', '--data', '{"ticket":42}'])
})

test('discovery picks the preferred endpoint, falls back to the Orca name and prefers an approved bridge', async () => {
  const [http] = await discover(fakeCli(), signal)
  assert.equal(http.address, 'peer.test')
  assert.equal(http.id, environment.id)
  assert.equal((await discover(fakeCli({ bridge: true }), signal))[0].bridge, true)
  const [offline] = await discover(fakeCli({ fail: 'host name' }), signal)
  assert.equal(offline.address, undefined)
  assert.equal(offline.name, environment.name)
  assert.equal(machineName('linux', 'mine'), 'mine')
  assert.equal(machineName('win32', 'mine'), 'mine')
  assert.equal(machineName('win32', ' '), 'Windows')
  assert.equal(machineName('darwin', 'mine'), 'Mac')
  assert.equal((await discover(fakeCli({ fail: 'plugin list' }), signal))[0].bridge, undefined)
})

// Each computer saved the others under its own labels. The names must not depend on that.
test('three machines seen from each of the three computers carry the same three names', async () => {
  const hosts: Record<string, { platform: string; machineName: string }> = {
    laptop: { platform: 'darwin', machineName: 'Example laptop' },
    desk: { platform: 'win32', machineName: 'Desk' },
    mini: { platform: 'win32', machineName: 'Mini' }
  }
  const labels: Record<string, Record<string, string>> = {
    laptop: { desk: '192.0.2.10', mini: 'Mini' }, desk: { laptop: 'MacOS', mini: 'small' }, mini: { laptop: 'notebook', desk: 'Desk PC' }
  }
  for (const side of Object.keys(hosts)) {
    const run = (async (args: string[]) => {
      const command = args.slice(0, 2).join(' ')
      const where = args.includes('--environment') ? args[args.indexOf('--environment') + 1] : side
      if (command === 'environment list') return { environments: Object.entries(labels[side]).map(([id, name]) =>
        ({ id, name, endpoints: [{ id: 'ws', kind: 'websocket', endpoint: `ws://${id}.test:6768` }] })) }
      if (command === 'host name') return hosts[where]
      if (command === 'plugin list') return { plugins: [] }
      throw new Error('Unexpected CLI command')
    }) as Cli
    const own = await ownName(run, signal, hosts[side].platform as NodeJS.Platform)
    const names = [own, ...(await discover(run, signal, own)).map(peer => peer.name)].sort()
    assert.deepEqual(names, ['Desk', 'Mac', 'Mini'], side)
  }
  assert.equal(await ownName(fakeCli({ fail: 'host name' }), signal, 'win32'), 'Windows')
  assert.equal(await ownName((async () => hosts.laptop) as unknown as Cli, signal, 'win32'), 'Windows')
})

test('a remote tunnel through localhost is never a route to the local ticket', async () => {
  for (const endpoint of ['ws://localhost:4567', 'ws://127.0.0.1:4567', 'ws://[::1]:4567', 'http://example.test']) {
    const run = ((args: string[]) => args[0] === 'environment'
      ? Promise.resolve({ environments: [{ ...environment, endpoints: [{ kind: 'websocket', endpoint }] }] })
      : fakeCli()(args)) as Cli
    assert.equal((await discover(run, signal))[0].address, undefined)
  }
})

test('inventory follows cursors and distinguishes live retained chats from settled or foreign dispatches', async () => {
  const live = { ...worker, host: 'local', state: 'ready', outcome: 'in_progress', workspace: 'workspace', liveness: 'live' }
  const run = (async (args: string[]) => {
    if (args[0] === 'worktree') return fakeCli()(args)
    if (args.includes('active')) return { workers: [{ ...live, liveness: 'exited' }, { ...live, host: 'peer' }] }
    if (!args.includes('--cursor')) return { nextCursor: 'more', workers: [{ ...live, state: 'succeeded' }] }
    assert.equal(args.at(-1), 'more')
    return { workers: [live, { ...live, outcome: 'succeeded' }, { ...live, workspace: 'unknown' }] }
  }) as Cli
  const info = await inventory(run, 'local', signal)
  assert.deepEqual((await listWorktrees(run, 'local', signal)).worktrees, info.trees)
  assert.deepEqual(info.workers, [{ ...worker, workspace: live.workspace }])
  assert.deepEqual(linkJobs([job], info.trees, true), { 14: worker.path })
})

test('paths must match uniquely on the same host, with Windows separators and branch checks', () => {
  const tree = { hostId: 'local', id: 'one', path: worker.path, branch: job.branch! }
  const others = [tree, { ...tree, id: 'two', path: 'D:/copy/sand', branch: 'other' }]
  assert.deepEqual(linkJobs([{ ...job, worktree: 'D:\\repos\\SAND' }], others, true), { 14: worker.path })
  assert.deepEqual(linkJobs([{ ...job, worktree: 'SAND' }], others, false), {})
  assert.deepEqual(linkJobs([{ ...job, branch: 'HEAD' }], others, true), {})
  assert.deepEqual(linkJobs([{ ...job, worktree: null }], [tree], true), {})
  assert.deepEqual(linkJobs([job], others, true), { 14: worker.path })
})

test('descriptive names never override a worktree match on a legacy host', async () => {
  const tree = { id: 'one', path: worker.path, branch: job.branch! }
  const foreign = { ...tree, id: 'two', hostId: 'remote', displayName: 'Check invoice totals' }
  const run = (async (args: string[]) => args[0] === 'worktree'
    ? { worktrees: [foreign, tree] } : { workers: [] }) as Cli
  const { trees } = await inventory(run, 'local', signal)
  assert.deepEqual(trees, [tree])
  const named = { ...job, display_name: foreign.displayName, description: 'Check totals on the other host.' }
  assert.deepEqual(linkJobs([named], trees, true), { 14: worker.path })
})

test('a worktree without a Git branch still exposes its named chat assignment', async () => {
  const tree = { id: 'win', path: worker.path, displayName: 'Rain timing', hostId: 'local' }
  const task = { ...worker, host: 'local', state: 'ready', workspace: tree.id, liveness: 'live' }
  const run = (async (args: string[]) => args[0] === 'worktree'
    ? { worktrees: [tree] } : { workers: args.includes('active') ? [task] : [] }) as Cli
  const info = await inventory(run, 'peer', signal)
  assert.equal(info.workers[0].workspaceName, 'Rain timing')
  assert.equal(info.workers[0].branch, '')
})

test('only approved idle and running bridge instances supersede HTTP and duplicate platforms retain their names', async () => {
  const environments = [
    { ...environment, id: 'one', name: 'first' },
    { ...environment, id: 'two', name: 'second', endpoints: [{ kind: 'ssh', endpoint: 'ssh://other' }] },
    { ...environment, id: 'three', name: 'third' }
  ]
  const run = (async (args: string[]) => {
    if (args[0] === 'environment') return { environments }
    if (args[0] === 'plugin') return { plugins: [{
      pluginKey: 'local.machine-queue', isDev: true, status: args.at(-1) === 'one' ? 'idle' : 'error'
    }] }
    return fakeCli()(args)
  }) as Cli
  const rows = await discover(run, signal)
  assert.deepEqual(rows.map(row => row.name), ['first', 'second', 'third'])
  assert.deepEqual(rows.map(row => row.bridge), [true, false, false])
  assert.deepEqual(rows.map(row => row.address), [undefined, undefined, 'peer.test'])
})

test('incomplete worktree pages yield a warning and failed plugin discovery falls back to HTTP', async () => {
  const run = (async (args: string[]) => args[0] === 'worktree'
    ? { worktrees: [], truncated: true } : fakeCli({ fail: 'plugin list' })(args)) as Cli
  const info = await inventory(run, 'peer', signal)
  assert.ok(info.error)
  assert.equal((await discover(run, signal))[0].address, 'peer.test')
})

test('desktop lookup without the CLI environment variable uses the platform executable and bounded IO', async ctx => {
  const original = process.env.ORCA_CLI_COMMAND
  ctx.after(() => { if (original !== undefined) process.env.ORCA_CLI_COMMAND = original })
  delete process.env.ORCA_CLI_COMMAND
  stubProgram(ctx, (file, args, options) => {
    const expected = process.platform === 'win32' ? 'orca.exe' : process.platform === 'linux' ? 'orca-ide' : 'orca'
    assert.equal(file, expected)
    assert.deepEqual(args, ['window', 'list', '--json'])
    assert.ok(options.windowsHide && options.maxBuffer > 0 && options.timeout > 0)
    return JSON.stringify({ ok: true, result: { windows: [] } })
  })
  assert.deepEqual(await cli(['window', 'list']), { windows: [] })
})

test('report only local confirmed terminal dispatches and prefer a current live assignment over older rows', async () => {
  const local = { ...worker, host:'local', workspace:'workspace', liveness:'live', state:'running' }
  const done = { ...local, state:'failed', dispatchId:'ctx_d' }
  const run = (async (args: string[]) => {
    if (args[0] === 'worktree') return fakeCli()(args)
    if (args.includes('active')) return { workers: [local] }
    return { workers: [done, {...done,host:'remote',dispatchId:'ctx_foreign'},
      { ...done,dispatchId:worker.dispatchId }, { ...done, state:'ready', outcome:'succeeded',dispatchId:'ctx_ok' }] }
  }) as Cli
  const info = await inventory(run,'local',signal)
  assert.deepEqual(info.ended,['ctx_d','ctx_ok'])
  assert.deepEqual(info.workers.map(w=>w.dispatchId),[worker.dispatchId])
})

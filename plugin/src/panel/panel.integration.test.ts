import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { panelDOM } from './dom.fixture.ts'
import { find } from './dom.ts'
import { panel } from './panel.ts'
import { panelPreferences } from './preferences.ts'
import { project } from '../provider/provider.fixture.ts'
import { MachineQueues } from '../provider/source.ts'
import { fakeCli, sample, worker } from '../queue.fixture.ts'
import { focusWorkspace, sidebar } from '../focus.ts'
import type { Cli } from '../orca.ts'
import type { Result } from '../protocol.ts'
import activate, { deactivate } from '../worker.ts'
import { mockOrca } from '../worker.fixture.ts'
import { loopback } from '../constants.ts'

/** Answers like a provider. With `peerPort` it also relays `/api/peer/` to that one peer, as the real service does over TLS. */
async function serve(ctx: TestContext, peerPort?: number) {
  const state = sample()
  const writes: unknown[] = []
  let status = 200
  const server = createServer(async (req, res) => {
    if (peerPort && req.url?.startsWith('/api/peer/')) {
      let sent = ''
      for await (const chunk of req) sent += chunk
      const reply = await fetch(`http://${loopback}:${peerPort}/api/${req.url.slice('/api/peer/'.length)}`, {
        method: req.method, body: req.method === 'POST' ? sent : undefined,
        headers: { 'Content-Type': req.headers['content-type'] ?? 'application/json' }
      })
      res.writeHead(reply.status, { 'Content-Type': 'application/json' }).end(await reply.text())
      return
    }
    if (req.url === '/api/snapshot' && req.method === 'GET') {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(state))
      return
    }
    if (req.method !== 'POST') return res.writeHead(404).end()
    let body = ''
    for await (const chunk of req) body += chunk
    const data = JSON.parse(body)
    writes.push({ data, origin: req.headers.origin, type: req.headers['content-type'] })
    switch (req.url) {
      case '/api/priority': state.jobs.waiting[0].priority = data.priority; break
      case '/api/mode':
        if (state.status.mode !== data.previous) return res.writeHead(409).end()
        state.status.mode = data.mode
        break
      case '/api/reminder':
        if (state.status.reminder_minutes !== data.previous) return res.writeHead(409).end()
        state.status.reminder_minutes = data.reminder_minutes
        state.status.reminder_author = 'Operator'
        break
      case '/api/estimate':
        state.jobs.waiting[0].estimate_seconds = data.estimate_seconds
        break
      default: return res.writeHead(404).end()
    }
    res.writeHead(204).end()
  })
  server.listen(0, loopback)
  await once(server, 'listening')
  ctx.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() }))
  return { port: (server.address() as AddressInfo).port, writes, state, setStatus(code: number) { status = code } }
}

async function twoServers(ctx: TestContext, run = fakeCli()) {
  const peer = await serve(ctx)
  const local = await serve(ctx, peer.port)
  const { config } = project(ctx)
  const orca = mockOrca()
  orca.ports.localPort = local.port
  orca.ports.peerPort = peer.port
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state,
    run, request: (target, options) => {
      const url = new URL(String(target))
      if (url.hostname === 'peer.test') url.hostname = loopback
      assert.equal(url.hostname, loopback)
      return fetch(url, options)
    }
  })
  ctx.after(deactivate)
  await activate(orca.api, queues, fakeCli())
  return { local, peer, orca, ...panelDOM(ctx) }
}

test('two servers must both support strict priority before a bulk edit can reach either one', async ctx => {
  const { local, peer, orca, doc, click, get } = await twoServers(ctx)
  const modes = ['priority', 'strict', 'shortest', 'throughput']
  peer.state.status.mode = 'priority'
  peer.state.status.scheduling_modes = modes
  local.state.status.mode = 'shortest'
  Object.assign(peer.state.jobs.waiting[0], { priority: 4, priority_bonus: 10, effective_priority: 14 })
  const refresh = panel(doc, () => orca.read(), orca.priority, orca.progress, orca.focus, 'en', orca.control)
  await refresh()
  // This computer opens first. Look at the peer's queue.
  click('#machines button')
  assert.match(get('#waiting .ticket').title, /4 \+ 10 for waiting = 14/)
  const select = find<HTMLSelectElement>(doc, '#mode')
  const strict = () => find<HTMLOptionElement>(doc, '#mode option[value="strict"]')
  const choose = () => {
    select.value = 'strict'
    select.dispatchEvent(new doc.defaultView!.Event('change'))
  }
  assert.equal(select.selectedOptions[0].textContent, 'Balanced')
  assert.ok(!strict().disabled)
  click('#modeAll')
  assert.ok(strict().disabled)
  choose()
  assert.ok(get('#modeDraft').hidden)
  local.state.status.scheduling_modes = modes
  await refresh()
  assert.ok(!strict().disabled)
  choose()
  assert.match(get('#changeSummary').textContent!, /Strict priority/)
  assert.equal(local.writes.length + peer.writes.length, 0)
  await find<HTMLButtonElement>(doc, '#modeApply').onclick!(new doc.defaultView!.PointerEvent('click'))
  for (const [server, previous] of [[local, 'shortest'], [peer, 'priority']] as const) {
    assert.equal(server.state.status.mode, 'strict')
    assert.deepEqual(server.writes, [{ data: { mode: 'strict', previous }, origin: undefined, type: 'application/json' }])
  }
})

test('a ticketed review on one host never marks an equal ticket on another or submits a reply', async ctx => {
  const { local, peer, orca, doc, get, click } = await twoServers(ctx)
  const pending = peer.state.jobs.waiting[0]
  pending.manual = true
  pending.human_prompt = { en: 'Check the totals' }
  const open = panel(doc, () => orca.read(), orca.priority, orca.progress, orca.focus, 'en', orca.control)
  await open()
  click('#machines button')
  const icon = () => get('#waiting .humanFlag use').getAttribute('href')
  assert.equal(icon(), '#plannedPerson')
  assert.equal(get('#showReviews').dataset.problems, undefined)
  assert.ok(!doc.querySelector('#machines .hand:not([hidden])'))
  peer.state.reviews = [{ id: 'report', ticket: pending.ticket, requester: 'Editor',
    question: 'Is the report ready?', impact: 'Export blocked' }]
  await open()
  assert.equal(icon(), '#person')
  assert.equal(get('#showReviews').dataset.problems, '1')
  assert.match(get('#bars [data-key="14"] .ticket').title, /Is the report ready/)
  click('#machines button:last-child')
  assert.ok(!get('#machines button:first-child .hand').hidden)
  assert.ok(get('#machines button:last-child .hand').hidden)
  assert.ok(get('#waiting .humanFlag').hidden)
  assert.doesNotMatch(get('#bars [data-key="14"] .ticket').title, /report/)
  assert.doesNotMatch(get('#graph button:last-child').title, /report/)
  click('#showReviews')
  assert.match(get('#inbox').textContent!, /Is the report ready/)
  peer.state.reviews = []
  await open()
  assert.equal(get('#showReviews').dataset.problems, undefined)
  assert.ok(!doc.querySelector('#machines .hand:not([hidden])'))
  click('#showQueue')
  click('#machines button')
  assert.equal(icon(), '#plannedPerson')
  assert.deepEqual([...peer.writes, ...local.writes], [])
})

test('one preference applies the same reminder interval to both queues without duplicate writes', { timeout: 5000 }, async ctx => {
  const { local, peer, orca, doc, get, click } = await twoServers(ctx)
  for (const host of [local, peer]) Object.assign(host.state.status, { mode: 'priority', reminder_minutes: 10 })
  Object.assign(peer.state.jobs.running[0], { attempt_since: 1430, estimate_seconds: 50, timing_alert: 'overdue', overdue_seconds: 20 })
  const update = panel(doc, () => orca.read(), orca.priority, orca.progress, orca.focus, 'en', orca.control)
  panelPreferences(doc, orca.api.settings, update.managed, () => {}, update.machines)
  await update()
  click('#machines button')
  assert.match(get('#running .runtimeAlert').textContent!, /0:20 over/)
  await get('#customize').onclick!.call(get('#customize'), new doc.defaultView!.PointerEvent('click'))
  const input = find<HTMLInputElement>(doc, '#preferences #reminderMinutes')
  assert.equal(input.value, '10')
  input.value = '8'
  await update()
  assert.equal(input.value, '8')
  assert.deepEqual([...peer.writes, ...local.writes], [])
  input.value = '15'
  input.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }))
  await find<HTMLFormElement>(doc, '#preferenceForm').onsubmit!(new doc.defaultView!.SubmitEvent('submit'))
  await update()
  await update()
  for (const server of [local, peer]) {
    assert.deepEqual(server.writes, [{ data: { previous: 10, reminder_minutes: 15 }, origin: undefined, type: 'application/json' }])
  }
  await get('#customize').onclick!.call(get('#customize'), new doc.defaultView!.PointerEvent('click'))
  assert.equal(input.value, '15')
  assert.match(get('#reminderStamp').textContent!, /Operator/)
  assert.equal(get('#reminderStatus').textContent, '')
})

test('one host edit, bulk mode, a worker link without a decision and separate histories through two real HTTP sockets',
  { timeout: 5000 }, async ctx => {
    const run = ((args: string[], signal: AbortSignal) => {
      if (args[0] !== 'orchestration' || !args.includes('active')) return fakeCli()(args, signal)
      return Promise.resolve({ workers: [{ ...worker, host: 'local', workspace: 'workspace', liveness: 'live' }] })
    }) as Cli
    const { local, peer, orca, doc, click, get } = await twoServers(ctx, run)
    orca.spaces.push({ id: 'win', hostId: 'runtime:peer', name: 'Rain timing', path: worker.path })
    for (const host of [local, peer]) {
      host.state.status.mode = host === local ? 'shortest' : 'priority'
      host.state.history = [10, 20, 30].map(n => ({
        id: String(n), label: host === local ? 'Local work' : 'Peer work', attempt: 1, ended_at: n,
        class: 'test', ticket: n, project_id: 'p', runtime_seconds: n, wait_seconds: 30, outcome: 'succeeded'
      }))
      host.state.reviews = [{ id: 'check', question: 'Continue?', dispatchId: worker.dispatchId,
        requester: 'User', impact: 'Next task' }]
    }
    let refreshed = Promise.withResolvers<void>()
    const update = panel(doc, async () => {
      const rows = await orca.read()
      refreshed.resolve()
      return rows
    }, orca.priority, orca.progress, orca.focus, 'en', orca.control)
    const finish = async (target: string) => {
      refreshed = Promise.withResolvers<void>()
      click(target)
      await refreshed.promise
      await Promise.resolve()
    }
    await update()
    click('#machines button')
    assert.equal((await orca.suggest({ project_id: 'p', class: 'test', machine: 'peer' }))?.seconds, 20)
    click('#waiting .disclosure')
    click('#waiting .editEstimate')
    assert.ok(get('#waiting .jobDetails').contains(get('#estimate')))
    click('#waiting .disclosure')
    assert.ok(get('#estimate').closest('[hidden]'))
    click('#waiting .disclosure')
    find<HTMLInputElement>(doc, '#minutes').value = '2.5'
    await finish('#applyTime')
    assert.equal(peer.state.jobs.waiting[0].estimate_seconds, 150)
    assert.equal(local.state.jobs.waiting[0].estimate_seconds, undefined)
    click('#modeAll')
    const mode = find<HTMLSelectElement>(doc, '#mode')
    assert.equal(mode.value, '')
    mode.value = 'throughput'
    mode.dispatchEvent(new doc.defaultView!.Event('change'))
    assert.equal(local.writes.length, 0)
    await finish('#modeApply')
    assert.equal(peer.state.status.mode, 'throughput')
    assert.equal(local.state.status.mode, 'throughput')
    click('#showReviews')
    click('#inbox .openWorker')
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(orca.opened, ['win'])
    assert.equal(peer.state.reviews?.length, 1)
    assert.equal(local.state.reviews?.length, 1)
    click('#showHistory')
    assert.match(get('#past').textContent!, /Peer work/)
    click('#machines button:last-child')
    assert.match(get('#past').textContent!, /Local work/)
    assert.equal(peer.writes.length, 2)
    assert.equal(local.writes.length, 1)
  })

test('two servers with identical ticket numbers, one confirmed change, outage, recovery and progress', { timeout: 5000 }, async ctx => {
  const { local, peer, orca, doc, click, get } = await twoServers(ctx)
  peer.state.jobs.waiting[0].exclusive = true
  const refreshed = Promise.withResolvers<void>()
  const update = panel(doc, async () => {
    const rows = await orca.read()
    if (rows[0].snapshot?.jobs.waiting[0].priority === 1) refreshed.resolve()
    return rows
  }, orca.priority, orca.progress)
  await update()
  click('#machines button')
  assert.equal(get('#graph button:last-child use').getAttribute('href'), '#lock')
  click('#waiting .ticket')
  assert.ok(!get('#waiting .jobBody').hidden)
  click('#waiting .priority')
  assert.ok(get('#waiting article').contains(get('#priority')))
  assert.equal(doc.querySelectorAll('dialog[open]').length, 0)
  const select = find<HTMLSelectElement>(doc, '#value')
  assert.ok(select.parentElement === get('#waiting .priority').parentElement)
  assert.ok(get('#waiting .priority').hidden)
  assert.ok(get('#priority').hidden)
  select.value = '1'
  select.dispatchEvent(new doc.defaultView!.Event('change'))
  assert.ok(!get('#priority').hidden)
  assert.equal(peer.writes.length, 0)
  click('#confirm')
  await refreshed.promise
  await Promise.resolve()
  assert.ok(!get('#waiting .priority').hidden)
  assert.equal(get('#waiting .priority').textContent, 'Wysoki')
  assert.deepEqual(peer.writes, [{ data: { ticket: 14, priority: 1 }, origin: undefined, type: 'application/json' }])
  assert.deepEqual(local.writes, [])
  assert.ok(get('#timeline').classList.contains('observed'))
  peer.setStatus(403)
  await update()
  assert.match(get('#connection').title, /HTTP 403/)
  assert.equal(get('#bars .pending .ticket use').getAttribute('href'), '#lock')
  assert.equal(get('#waiting .priority').textContent, 'Wysoki')
  assert.ok(find<HTMLButtonElement>(doc, '#waiting .priority').disabled)
  assert.equal(get('#cursorLabel').textContent, 'Ostatni odczyt')
  assert.equal((await orca.progress({ machine: 'peer', ticket: 13, estimate_seconds: 50 })).ok, false)
  click('#machines button:last-child')
  assert.equal(get('#bars .pending .ticket use').getAttribute('href'), '#group')
  assert.equal(get('#waiting .priority').textContent, 'Poza listą · -3')
  peer.setStatus(200)
  assert.ok((await orca.progress({ machine: 'peer', ticket: 13, progress: { done: 3, total: 4 } })).ok)
  await update()
  click('#machines button:first-child')
  assert.equal(get('#bars .pending .ticket use').getAttribute('href'), '#lock')
  assert.ok(!find<HTMLButtonElement>(doc, '#waiting .priority').disabled)
  assert.match(get('#running .progress').textContent!, /75%/)
  assert.ok(!get('#timeline').classList.contains('observed'))
  assert.ok(!get('#bars .active .track').hidden)
})

test('a paired CPU sample reaches the desktop alongside a different local reading', async ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const local = await serve(ctx)
  const remote = sample()
  remote.status.cpu = { logical: 16, usage: 65.4 }
  const { config } = project(ctx)
  const cli = fakeCli({ bridge: true })
  const run = (async (args: string[]) => {
    if (args.includes('queue.local')) return { result: remote }
    return cli(args)
  }) as Cli
  const queues = new MachineQueues(config, assert.fail, {
    run, cpu: async state => ({ ...state, status: { ...state.status, cpu: { logical: 8, usage: 12 } } })
  })
  queues.setPorts({ localPort: local.port })
  ctx.after(() => queues.close())
  const update = panel(doc, refresh => queues.read(refresh), () => assert.fail(), () => assert.fail())
  await update()
  click('#machines button')
  assert.equal(get('#machines button .tabCpu').textContent, '65,4%')
  assert.equal(get('#machines button:last-child .tabCpu').textContent, '12%')
  assert.match(get('#cpuUsage').textContent!, /65,4%/)
  click('#machines button:last-child')
  assert.match(get('#cpuUsage').textContent!, /12%/)
  assert.deepEqual(local.writes, [])
})

test('a paired job can open only its native desktop ID and never clicks a row in the project list', async ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const server = await serve(ctx)
  const { config } = project(ctx)
  const orca = mockOrca()
  const ticket = server.state.jobs.waiting[0]
  ticket.label = 'Scene test [omq:ctx_0123456789ab:180]'
  ticket.worktree = ticket.branch = null
  const tree = { id: 'target', displayName: 'Rain timing', path: worker.path, hostId: 'local' }
  const dispatch = { ...worker, host: 'local', state: 'ready', outcome: 'in_progress', workspace: tree.id,
    dispatchId: 'ctx_0123456789ab', liveness: 'live' }
  const run = (async (args: string[]) => {
    const [group] = args
    if (group === 'worktree') return { worktrees: [tree] }
    if (group === 'orchestration') return { workers: args.includes('active') && args.includes('peer') ? [dispatch] : [] }
    assert.notEqual(group, 'computer')
    return fakeCli()(args)
  }) as Cli
  const queues = new MachineQueues(config, assert.fail, {
    cpu: async state => state, run, request: (target, options) => {
      const url = new URL(String(target))
      url.hostname = loopback
      url.port = String(server.port)
      // Both machines are this one server, so the local relay to the peer answers from it too.
      url.pathname = url.pathname.replace('/api/peer/', '/api/')
      return fetch(url, options)
    }
  })
  ctx.after(() => queues.close())
  const machines = await queues.read(true)
  const hidden = await sidebar(orca.api, machines)
  const lookup = Promise.withResolvers<Result>()
  const manual = panel(doc, async () => hidden, () => assert.fail(), () => assert.fail(),
    request => {
      const operation = focusWorkspace(orca.api, hidden, request)
      lookup.resolve(operation)
      return operation
    })
  await manual()
  click('#machines button')
  click('#waiting .ticket')
  assert.ok(!get('#waiting .label').classList.contains('linked'))
  assert.match(get('#waiting .owner').textContent!, /Rain timing/)
  click('#waiting .owner button')
  await lookup.promise
  assert.equal((get('#workspaceLookup') as HTMLDialogElement).open, true)
  assert.equal((get('#workspaceName') as HTMLInputElement).value, tree.displayName)
  assert.equal(get('#navigation').textContent, '')
  click('#closeLookup')
  assert.deepEqual(orca.opened, [])
  orca.spaces.push({ id: 'desktop-id', hostId: 'runtime:peer', path: worker.path, name: tree.displayName })
  const rows = await sidebar(orca.api, machines)
  assert.ok(!rows[0].workersError, rows[0].workersError)
  assert.equal(rows[0].workers[0].workspaceName, tree.displayName)
  const result = Promise.withResolvers<Result>()
  const update = panel(doc, async () => rows, () => assert.fail(), () => assert.fail(), request => {
    const operation = focusWorkspace(orca.api, rows, request)
    result.resolve(operation)
    return operation
  })
  await update()
  click('#machines button')
  assert.equal(get('#waiting .label').textContent, 'Scene test')
  assert.match(get('#waiting .owner').textContent!, /Rain timing/)
  assert.deepEqual([...doc.querySelectorAll('#workers .backlink')].map(button => button.textContent), ['#13', '#14'])
  assert.equal(get('#bars>div:last-child .estimate').textContent, '~3:00')
  click('#waiting .ticket')
  click('#waiting .label')
  assert.deepEqual(await result.promise, { ok: true })
  assert.deepEqual(orca.opened, ['desktop-id'])
  assert.deepEqual(server.writes, [])
})

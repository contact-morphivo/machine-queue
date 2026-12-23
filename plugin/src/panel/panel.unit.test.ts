import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { panelDOM } from './dom.fixture.ts'
import { panel, startPanel } from './panel.ts'
import { poll, second } from '../constants.ts'
import { machine } from '../queue.fixture.ts'
import { find } from './dom.ts'
import type { Machine } from '../protocol.ts'

test('a raised hand follows each host across tabs and stale reads without turning a plan into an alert', async t => {
  const { doc, get, click } = panelDOM(t)
  const peer = machine()
  const local = machine('local')
  let rows = [peer, local]
  const update = panel(doc, async () => rows, () => assert.fail(), () => assert.fail(), undefined, 'pl')
  peer.waitWarning = { enabled: true, minutes: 10 }
  peer.snapshot!.jobs.waiting[0].manual = true
  peer.snapshot!.jobs.waiting[0].human_prompt = { en: 'Later' }
  await update()
  const left = get('#machines button:first-child .hand')
  const right = get('#machines button:last-child .hand')
  assert.ok(left.hidden && right.hidden)
  click('#machines button:last-child')
  const question = { id: 'check', question: 'Ready?', requester: 'Reviewer', impact: 'Blocks export' }
  peer.snapshot!.reviews = [question]
  await update()
  assert.ok(!left.hidden && right.hidden)
  assert.equal(get('#machines button:last-child').getAttribute('aria-pressed'), 'true')
  assert.match(left.title, /Czeka na mnie.*1/)
  assert.equal(left.getAttribute('aria-label'), left.title)
  assert.match(get('#machines button').title, /Czeka na mnie.*1/)
  assert.ok(!get('#machines button .warnings').hidden)
  assert.ok(get('#machines button .errors').hidden)
  peer.snapshot!.jobs.running[0].manual = true
  local.snapshot!.reviews = [question]
  await update()
  assert.ok(!left.hidden && !right.hidden)
  assert.match(left.title, /Czeka na mnie.*2/)
  assert.match(right.title, /Czeka na mnie.*1/)
  assert.equal(get('#showReviews').dataset.problems, '3')
  rows = [{ ...peer, snapshot: null, error: 'Offline' }, local]
  await update()
  assert.ok(!left.hidden)
  assert.match(left.title, /Ostatni odczyt/)
  local.language = 'en'
  rows = [machine(), local]
  await update()
  assert.ok(left.hidden)
  assert.equal(left.title, '')
  assert.match(right.title, /Needs you.*1/)
  local.snapshot!.reviews = []
  await update()
  assert.ok(right.hidden)
  assert.ok(!doc.querySelector('#machines .hand:not([hidden])'))
})

test('keeps the previous data, locks stale controls and exposes the cause in the connection tooltip', async t => {
  const { get, doc, click } = panelDOM(t)
  const peer = machine()
  const local = machine('second')
  let rows: Machine[] = [peer, local]
  let fail = false
  const updates: boolean[] = []
  const update = panel(doc, async force => {
    updates.push(force)
    if (fail) throw new Error('test failure')
    return rows
  }, () => assert.fail(), () => assert.fail())
  await update()
  const stamp = get('#stamp').textContent
  const card = get('#running article')
  const edit = find<HTMLButtonElement>(doc, '#waiting .priority')
  assert.ok(!edit.disabled)
  assert.ok(get('#connection').title.includes('Połączono'))
  assert.match(get('#waiting .reason').textContent!, /^Czeka na #13$/)
  assert.ok(get('#waiting .helpText').hidden)
  click('#waiting .disclosure')
  click('#waiting .help')
  assert.match(get('#waiting .helpText').textContent!, /Wcześniejszy/)
  assert.ok(!get('#waiting .helpText').hidden)
  rows = [{ ...peer, snapshot: null, error: 'HTTP 503' }, local]
  await update()
  assert.equal(card, get('#running article'))
  assert.equal(get('#stamp').textContent, stamp)
  assert.ok(!get('main').hidden)
  assert.ok(edit.disabled)
  assert.ok(get('#connection').title.includes('503'))
  assert.match(get('#connection').title, /Ostatni/)
  assert.ok(!get('#machines button').classList.contains('offline'))
  assert.match(get('#connection').title, /1\/3/)
  assert.equal(get('#feedback').textContent, '')
  await update()
  assert.ok(!get('#machines button').classList.contains('offline'))
  await update()
  assert.ok(get('#machines button').classList.contains('offline'))
  assert.equal(get('#feedback').textContent, '')
  assert.match(get('#state').textContent!, /odczyt/)
  assert.match(get('#state').title, /503/)
  assert.ok(find<HTMLButtonElement>(doc, '#bars .estimate').disabled)
  click('#machines button:last-child')
  assert.ok(!edit.disabled)
  click('#machines button')
  assert.ok(edit.disabled)
  rows = [peer, local]
  await update()
  assert.ok(!edit.disabled)
  fail = true
  await update()
  assert.ok(!get('main').hidden)
  assert.ok(edit.disabled)
  assert.match(get('#connection').title, /Orca/)
  fail = false
  click('#refresh')
  await Promise.resolve()
  assert.equal(updates.at(-1), true)
  assert.ok(!edit.disabled)
})

test('the tabs compare host CPU and distinguish a cached reading from a live zero', async t => {
  const { get, doc, click } = panelDOM(t)
  const peer = machine()
  const local = machine('second')
  peer.snapshot!.status.cpu = { logical: 28, usage: 51.8 }
  local.snapshot!.status.cpu = { logical: 10, usage: 0 }
  peer.snapshot!.jobs.waiting[0].since = 250
  let rows = [peer, local]
  const update = panel(doc, async () => rows, () => assert.fail(), () => assert.fail())
  await update()
  const other = get('#machines button:last-child')
  const first = get('#machines button')
  assert.match(first.textContent!, /51,8%/)
  assert.match(first.title, /CPU.*51,8%/)
  assert.match(other.textContent!, /0%/)
  assert.equal(get('#machines button .warnings b').textContent, '1')
  assert.ok(get('#machines button .errors').hidden)
  assert.match(first.title, /Ostrzeżenia.*1/)
  peer.snapshot!.problems.push({ type: 'dead_pid', tickets: [13] })
  await update()
  assert.ok(!get('#machines button .errors').hidden)
  assert.equal(get('#machines button .errors b').textContent, '1')
  assert.ok(!get('#machines button .warnings').hidden)
  assert.match(first.title, /Błędy.*1/)
  peer.snapshot!.jobs.waiting[0].since = peer.snapshot!.status.sampled_at
  peer.snapshot!.problems = []
  await update()
  assert.ok(get('#machines button .errors').hidden)
  assert.ok(get('#machines button .warnings').hidden)
  rows = [{ ...peer, snapshot: null, error: 'HTTP 503' }, local]
  await update()
  assert.match(get('#cpuUsage').textContent!, /Ostatnio 51,8%/)
  assert.match(first.title, /Ostatnio 51,8%/)
  assert.match(first.title, /503/)
  assert.equal(get('#machines button .tabCpu').textContent, '—')
  click('#machines button:last-child')
  assert.equal(get('#cpuUsage').textContent, 'zajęte 0%')
  peer.snapshot!.status.cpu.usage = 27.1
  rows = [peer, local]
  await update()
  assert.equal(get('#machines button'), first)
  assert.match(first.textContent!, /27,1%/)
  assert.equal(get('#cpuUsage').textContent, 'zajęte 0%')
})

test('open the first connected queue and keep a manual selection even when it is offline', async t => {
  const { get, doc, click } = panelDOM(t)
  const local = machine('local')
  const offline = { ...machine(), snapshot: null, error: 'Offline' }
  let rows: Machine[] = [offline, local]
  const update = panel(doc, async () => rows, () => assert.fail(), () => assert.fail())
  await update()
  assert.equal(get('#machines button:last-child').getAttribute('aria-pressed'), 'true')
  assert.ok(!get('main').hidden)
  click('#machines button')
  await update()
  assert.equal(get('#machines button').getAttribute('aria-pressed'), 'true')
  assert.ok(get('main').hidden)
  rows = [local, machine()]
  await update()
  assert.equal(get('#machines button:last-child').getAttribute('aria-pressed'), 'true')
  assert.ok(!get('main').hidden)
})

test('this computer opens first even when listed after connected peers, and a peer opens only while it is down', async t => {
  const { get, doc } = panelDOM(t)
  const local = machine('local')
  let rows: Machine[] = [machine('first'), machine('second'), local]
  const update = panel(doc, async () => rows, () => assert.fail(), () => assert.fail())
  await update()
  assert.equal(get('#machines button:last-child').getAttribute('aria-pressed'), 'true')
  const other = panelDOM(t)
  rows = [machine('first'), { ...local, snapshot: null, error: 'Offline' }]
  await panel(other.doc, async () => rows, () => assert.fail(), () => assert.fail())()
  assert.equal(other.get('#machines button').getAttribute('aria-pressed'), 'true')
})

test('an empty or initially offline source has an accessible status and can recover', async t => {
  const { get, doc } = panelDOM(t)
  let rows: Machine[] = []
  const update = panel(doc, async () => rows, () => assert.fail(), () => assert.fail())
  await update()
  assert.match(get('#feedback').textContent!, /kolejki/)
  rows = [{ ...machine(), snapshot: null, error: 'Brak połączenia' }]
  await update()
  assert.ok(get('main').hidden)
  assert.match(get('#feedback').textContent!, /Łączenie/)
  await update()
  await update()
  assert.equal(get('#feedback').textContent, 'Brak połączenia')
  rows = [machine()]
  await update()
  assert.ok(!get('main').hidden)
})

test('only the current lookup can show a selected workspace name and closing it leaves the card expanded', async t => {
  const { get, doc, click } = panelDOM(t)
  const peer = machine()
  const search = { name: 'Film <test>', host: 'Test host' }
  peer.spaces = [{ id: 'win', name: search.name, path: peer.workers[0].path, hostId: 'runtime:peer', badge: search.host }]
  const update = panel(doc, async () => [peer, machine('second')], () => assert.fail(), () => assert.fail(),
    async () => ({ ok: false as const, message: 'Unavailable', search }))
  await update()
  click('#waiting .label')
  const dialog = get('#workspaceLookup') as HTMLDialogElement
  const input = get('#workspaceName') as HTMLInputElement
  click('#waiting .owner button')
  await Promise.resolve()
  assert.ok(dialog.open)
  assert.equal(input.value, search.name)
  assert.equal(input.selectionEnd, input.value.length)
  assert.equal(get('#workspaceHost').textContent, search.host)
  assert.equal(get('#navigation').textContent, '')
  get('#copyWorkspace').dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.ok(!get('#waiting .jobDetails').hidden)
  click('#closeLookup')
  assert.ok(!dialog.open)
  assert.ok(!get('#waiting .jobDetails').hidden)
  click('#waiting .owner button')
  click('#machines button:last-child')
  await Promise.resolve()
  assert.ok(!dialog.open)
})

test('opening a workspace and failures stay inside the status line through polls and clear on a host change', async t => {
  const { get, doc, click } = panelDOM(t)
  const peer = machine()
  peer.spaces = [{ id: 'win', name: 'Rain timing', path: peer.workers[0].path, hostId: 'runtime:peer' }]
  const failure = Promise.withResolvers<{ ok: false; message: string }>()
  let count = 0
  const update = panel(doc, async () => [peer, machine('second')], () => assert.fail(), () => assert.fail(), async () => {
    if (count++) throw Error('unavailable')
    return failure.promise
  })
  await update()
  click('#waiting .label')
  const navigation = get('#navigation')
  assert.ok(get('#state').parentElement === navigation.parentElement)
  assert.match(navigation.textContent!, /Otwieram/)
  assert.equal(get('#feedback').textContent, '')
  await update()
  assert.match(navigation.textContent!, /Otwieram/)
  assert.equal(get('#feedback').textContent, '')
  failure.resolve({ ok: false, message: 'Select Rain timing' })
  await failure.promise
  await update()
  assert.match(navigation.textContent!, /Rain timing/)
  assert.equal(navigation.title, navigation.textContent)
  assert.equal(navigation.tabIndex, 0)
  assert.equal(get('#feedback').textContent, '')
  await update()
  assert.match(navigation.textContent!, /Rain timing/)
  click('#waiting .owner button')
  await Promise.resolve()
  assert.match(navigation.textContent!, /Orca/)
  click('#machines button:last-child')
  assert.equal(navigation.textContent, '')
  assert.equal(navigation.tabIndex, -1)
  assert.equal(get('#feedback').textContent, '')
})

test('success and delayed responses never bring back an old navigation message', async t => {
  const { get, doc, click } = panelDOM(t)
  const peer = machine()
  peer.spaces = [{ id: 'win', name: 'Rain timing', path: peer.workers[0].path, hostId: 'runtime:peer' }]
  const first = Promise.withResolvers<{ ok: false; message: string }>()
  let count = 0
  const update = panel(doc, async () => [peer], () => assert.fail(), () => assert.fail(),
    () => count++ ? Promise.resolve({ ok: true }) : first.promise)
  await update()
  click('#waiting .label')
  click('#waiting .label')
  await Promise.resolve()
  assert.equal(get('#navigation').textContent, '')
  first.resolve({ ok: false, message: 'Older result' })
  await first.promise
  assert.equal(get('#navigation').textContent, '')
  assert.equal(get('#feedback').textContent, '')
})

test('an aggregate reminder opens its own machine and reports failures even from a different selected host', async t => {
  const { get, doc, click } = panelDOM(t)
  const peer = machine()
  peer.spaces = [{ id: 'win', name: 'Rain timing', path: peer.workers[0].path, hostId: 'runtime:peer' }]
  peer.snapshot!.reviews = [{ id: 'review', question: 'Ready?', requester: 'Alex', impact: 'Test',
    dispatchId: peer.workers[0].dispatchId }]
  const update = panel(doc, async () => [machine('local'), peer], () => assert.fail(), () => assert.fail(),
    async target => ({ ok: false, message: 'Check ' + target.machine }))
  await update()
  click('#showReviews')
  click('#inbox .openWorker')
  await Promise.resolve()
  assert.equal(get('#navigation').textContent, 'Check peer')
  assert.equal(get('#feedback').textContent, '')
})

test('polling while a read is pending does not pile up calls', async t => {
  const { doc } = panelDOM(t)
  const { promise, resolve } = Promise.withResolvers<Machine[]>()
  let calls = 0
  const update = panel(doc, () => { calls++; return promise }, () => assert.fail(), () => assert.fail())
  const first = update()
  await update()
  await update()
  resolve([machine()])
  await first
  assert.equal(calls, 1)
})

test('the actual frame binds the locale, separate timers and all mutations through the typed bridge', async t => {
  const { get, doc, click } = panelDOM(t)
  const peer = machine()
  peer.workers = []
  peer.spaces = [{ id: 'win', name: 'Rain timing', path: peer.worktrees[14], hostId: 'runtime:peer' }]
  const calls: string[] = []
  const timers = new Map<number, () => void>()
  const request = async (name: string, input: unknown) => {
    calls.push(name)
    if (name !== 'queue.read') return { ok: true }
    assert.equal((input as { locale: string }).locale, 'fr-CA')
    return [peer]
  }
  await startPanel(doc, { locale: 'fr-CA', plugin: { request } } as unknown as typeof orca,
    (callback, interval) => timers.set(interval, callback))
  assert.equal(get('h1').textContent, 'Machine queue')
  timers.get(second)!()
  assert.deepEqual(calls, ['queue.read'])
  timers.get(poll.panel)!()
  await Promise.resolve()
  click('#waiting .owner button')
  assert.equal(calls.at(-1), 'queue.focus')
  click('#waiting .priority')
  const select = find<HTMLSelectElement>(doc, '#value')
  assert.ok(select.parentElement === get('#waiting .priority').parentElement)
  select.value = '1'
  select.dispatchEvent(new doc.defaultView!.Event('change'))
  click('#confirm')
  assert.equal(calls.at(-1), 'queue.priority')
  await Promise.resolve()
  assert.equal(doc.activeElement, get('#waiting .priority'))
  click('#bars button.estimate')
  find<HTMLInputElement>(doc, '#minutes').value = '8'
  click('#applyTime')
  assert.equal(calls.at(-1), 'queue.progress')
})

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { panelDOM } from './dom.fixture.ts'
import { panel, startPanel } from './panel.ts'
import { preferences } from '../preferences.ts'
import { find } from './dom.ts'
import { machine } from '../queue.fixture.ts'
import type { Focus, Report, Update } from '../protocol.ts'

test('editing the estimate in a folded timeline row opens that same card and keeps the draft as work starts', async ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const m = machine()
  const s = m.snapshot!
  const update = panel(doc, async () => [m], () => assert.fail(), () => assert.fail())
  await update()
  click('#waiting .estimate')
  assert.ok(!get('#waiting .jobBody').hidden)
  const minutes = find<HTMLInputElement>(doc, '#minutes')
  assert.ok(get('#waiting .jobDetails').contains(minutes))
  minutes.value = '17'
  s.status.sampled_at++
  await update()
  assert.ok(doc.activeElement === minutes)
  assert.equal(minutes.value, '17')
  s.jobs.running.push(s.jobs.waiting.pop()!)
  await update()
  const started = get('#running [data-key="14"] .jobBody')
  assert.ok(!started.hidden && started.contains(minutes))
  assert.equal(minutes.value, '17')
  click('#cancelTime')
  assert.ok(get('#estimate').hidden)
  click('#running .estimate')
  assert.ok(started.hidden)
  assert.ok(get('#running [data-key="13"] .jobBody').contains(minutes))
})

test('Needs you opens the matching host and job, while only its confirmed card can stop the manual process', async ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const local = machine('local')
  const peer = machine()
  const job = peer.snapshot!.jobs.running[0]
  job.manual = true
  job.human_prompt = { en: 'Check the preview' }
  job.can_end_manual = true
  peer.snapshot!.status.mode = 'priority'
  const changes: Update[] = []
  const update = panel(doc, async () => [local, peer], () => assert.fail(), () => assert.fail(), undefined, 'en',
    async change => { changes.push(change); return { ok: true } })
  await update()
  click('#showReviews')
  assert.equal(doc.querySelector('#inbox .confirmEnd'), null)
  click('#inbox .showTicket')
  assert.equal(get('#machines [aria-pressed=true]').dataset.key, 'peer')
  assert.equal(get('#overview').hidden, false)
  assert.equal(get('#running .jobDetails').hidden, false)
  click('#running .endManual')
  click('#machines [data-key=local]')
  assert.ok(get('#running .manualTools').hidden)
  click('#machines [data-key=peer]')
  assert.ok(get('#running .endCheck').hidden)
  click('#running .endManual')
  click('#showHistory')
  click('#showQueue')
  assert.ok(get('#running .endCheck').hidden)
  click('#running .endManual')
  assert.match(get('#running .endWarning').textContent!, /Cancelled/)
  assert.deepEqual(changes, [])
  click('#running .confirmEnd')
  assert.deepEqual(changes, [{ machine: peer.id, change: { action: 'end-manual', pid: job.pid,
    ticket: job.ticket, since: job.since } }])
})

test('manual work appears in the plan before an answer is due and clears on completion', async ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const host = machine()
  const state = host.snapshot!
  const job = state.jobs.waiting[0]
  job.manual = true
  job.human_prompt = { en: 'Check the totals.', pl: 'Sprawdź sumy.' }
  job.estimated_start = state.status.sampled_at + 60
  job.estimated_end = job.estimated_start + 120
  state.status.mode = 'priority'
  state.projected = [[job.ticket]]
  const update = panel(doc, async () => [host], () => assert.fail(), () => assert.fail())
  const graph = '#graph button[data-ticket="14"]'
  const bar = '#bars [data-key="14"]'
  const mark = (selector: string) => get(selector + ' .humanFlag:not([hidden]) use').getAttribute('href')
  await update()
  for (const selector of [graph, bar, '#waiting']) assert.equal(mark(selector), '#plannedPerson')
  assert.equal(get(graph + ' use').getAttribute('href'), '#group')
  assert.match(get(graph).getAttribute('aria-label')!, /Sprawdź sumy/)
  assert.match(get(bar + ' .humanTime').textContent!, /~\d\d:\d\d/)
  assert.equal(get('#showReviews').dataset.problems, undefined)
  click('#actual')
  assert.equal(mark(graph), '#plannedPerson')
  state.status.sampled_at = job.estimated_start + 1
  await update()
  for (const selector of [graph, bar, '#waiting']) {
    assert.doesNotMatch(get(selector + ' .humanFlag').title, /~\d\d:\d\d/)
  }
  state.jobs.running.push(state.jobs.waiting.pop()!)
  job.waits_for = []
  job.why = ''
  await update()
  for (const selector of [graph, bar, '#running article:last-child']) assert.equal(mark(selector), '#person')
  assert.equal(get('#showReviews').dataset.problems, '1')
  click('#showReviews')
  assert.match(get('#inbox').textContent!, /Sprawdź sumy/)
  assert.ok(!doc.querySelector('#inbox form'))
  state.jobs.running.pop()
  await update()
  assert.equal(get('#showReviews').dataset.problems, undefined)
  assert.ok(!doc.querySelector(graph))
  assert.ok(!doc.querySelector(bar))
  assert.ok(!doc.querySelector('.humanFlag:not([hidden])'))
})

test('the frame preserves edited levels across snapshots and refreshes the selected machine after saving', async ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const peer = machine()
  const fields: Record<string, unknown> = {}
  const settings = { async get() { return fields }, async set(key: string, value: unknown) { fields[key] = value } }
  const requests: string[] = []
  const plugin = { async request(name: string) {
    requests.push(name)
    return [{ ...peer, priorityLevels: preferences(fields).priorityLevels }]
  } }
  peer.snapshot!.status.instance = 'service'
  await startPanel(doc, { settings, plugin, locale: 'en-US' } as unknown as typeof orca, () => {})
  click('#customize')
  await Promise.resolve()
  assert.equal(get('#legacySettings').hidden, true)
  const name = find<HTMLInputElement>(doc, '#levels .prefName')
  name.value = 'Background'
  click('#refresh')
  await Promise.resolve()
  assert.equal(name.value, 'Background')
  const form = find<HTMLFormElement>(doc, '#preferenceForm')
  await form.onsubmit!.call(form, new doc.defaultView!.SubmitEvent('submit'))
  assert.match(preferences(fields).priorityLevels, /Background/)
  assert.deepEqual(requests, ['queue.read', 'queue.read', 'queue.read'])
})

test('language override, estimates, custom priorities and worker activation work in the full panel', async ctx => {
  const { get, doc, click } = panelDOM(ctx)
  const peer = machine()
  peer.snapshot!.jobs.running[0].exclusive = true
  peer.language = 'en'
  peer.spaces = [{ id: 'win', name: 'Rain timing', path: peer.workers[0].path, hostId: 'runtime:peer' }]
  peer.priorityLevels = '-3=Info, 0=Build, 1=Quick'
  const focus: Focus[] = []
  const estimates: Report[] = []
  const update = panel(doc, async () => [peer], () => assert.fail(),
    async report => { estimates.push(report); return { ok: true } },
    async target => { focus.push(target); return { ok: true } }, 'pl-PL')
  await update()
  assert.equal(doc.documentElement.lang, 'en')
  assert.equal(get('h1').textContent, 'Machine queue')
  assert.equal(get('#waiting .priority').textContent, 'Info')
  assert.equal(get('#waiting .ticket').dataset.priority, '-3')
  assert.match(get('#waiting .ticket').title, /Base priority -3 · Info/)
  assert.match(get('#graph button:last-child').getAttribute('aria-label')!, /Base priority -3 · Info/)
  assert.equal(get('#timeHeading').textContent, 'Timeline')
  assert.equal(get('#estimateColumn b').textContent, 'Estimate')
  assert.equal(get('#estimateColumn span').textContent, 'min:sec')
  assert.match(get('#estimateColumn').title, /excluding the wait/)
  assert.equal(get('#cursorLabel').textContent, 'Now')
  assert.match(get('#eta').textContent!, /Elapsed/)
  assert.equal(get('#bars .estimate').textContent, 'Set estimate')
  assert.match(get('#bars .ticket').title, /Exclusive machine access/)
  assert.match(get('#graph button:last-child').getAttribute('aria-label')!, /Shared/)
  assert.ok(get('#waiting .jobDetails').hidden)
  click('#waiting .disclosure')
  click('#waiting .owner button')
  assert.match(get('#waiting .owner button').textContent!, /Rain timing/)
  click('#waiting .label')
  click('#waiting .resources')
  click('#waiting .help')
  assert.ok(!get('#waiting .jobDetails').hidden)
  click('#running .ticket')
  assert.deepEqual(focus, Array(2).fill({ machine: peer.id, workspace: 'win' }))
  assert.ok(get('#waiting .jobDetails').hidden)
  assert.ok(!get('#running .jobDetails').hidden)
  assert.ok(get('#waiting .label').title.includes('Rain timing'))
  assert.ok(!get('#running .label').classList.contains('linked'))
  click('#bars button.estimate')
  find<HTMLInputElement>(doc, '#minutes').value = '8'
  click('#applyTime')
  await Promise.resolve()
  assert.equal(estimates[0].estimate_seconds, 480)
  await Promise.resolve()
  peer.language = 'auto'
  peer.priorityLevels = 'invalid'
  await update()
  assert.equal(doc.documentElement.lang, 'pl')
  assert.equal(get('h1').textContent, 'Kolejka maszyny')
  assert.equal(get('#estimateColumn b').textContent, 'Estymata')
  assert.equal(get('#estimateColumn span').textContent, 'min:sek')
  assert.match(get('#estimateColumn').title, /bez oczekiwania/)
  assert.match(get('#bars .ticket').title, /na wyłączność/)
  assert.match(get('#graph button:last-child').getAttribute('aria-label')!, /Współdzielone/)
  assert.match(get('#feedback').textContent!, /priorytetu/)
  assert.equal(find<HTMLButtonElement>(doc, '#waiting .priority').disabled, true)
})

test('processor readings change locale with the panel and stay distinct from reservations', async ctx => {
  const { get, doc } = panelDOM(ctx)
  const peer = machine()
  peer.snapshot!.status.cpu = { logical: 12, usage: 25.7 }
  peer.language = 'en'
  const update = panel(doc, async () => [peer], () => assert.fail(), () => assert.fail())
  await update()
  assert.equal(get('#machines .tabCpu').textContent, '25.7%')
  assert.equal(get('#cpuUsage').textContent, '25.7% used')
  assert.equal(get('#running .cpu').textContent, 'CPU × 4')
  peer.language = 'pl'
  await update()
  assert.equal(get('#machines .tabCpu').textContent, '25,7%')
})

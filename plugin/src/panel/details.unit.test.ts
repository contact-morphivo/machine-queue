import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { machine } from '../queue.fixture.ts'
import { panelDOM } from './dom.fixture.ts'
import { machineView } from './view.ts'

const unexpectedEdit = () => assert.fail('Unexpected edit')

test('a card opening above the graph keeps its selected node under the pointer until Show job', ctx => {
  const { get, doc, click } = panelDOM(ctx)
  machineView(doc, unexpectedEdit, unexpectedEdit)(machine())
  const main = get('main')
  const graph = get('#graph')
  const body = get('#waiting .jobBody')
  main.scrollTop = 90
  graph.getBoundingClientRect = () => ({ top: 350 + (body.hidden ? 0 : 210) - main.scrollTop } as DOMRect)
  const initial = graph.getBoundingClientRect().top
  click('#graph button:last-child')
  assert.ok(!body.hidden)
  assert.equal(graph.getBoundingClientRect().top, initial)
  click('#links .clear')
  assert.ok(body.hidden)
  assert.equal(graph.getBoundingClientRect().top, initial)
})

test('one choice drives the graph, links and queue cards in both directions', t => {
  const { doc, get, click } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const host = machine()
  draw(host)
  function expectSelection(ticket?: number) {
    const pressed = [...doc.querySelectorAll<HTMLElement>('#graph [aria-pressed=true]')]
    const expanded = [...doc.querySelectorAll<HTMLElement>('#overview article:has(.jobDetails:not([hidden]))')]
    const wanted = ticket === undefined ? [] : [ticket]
    assert.deepEqual(pressed.map(node => Number(node.dataset.ticket)), wanted)
    assert.deepEqual(expanded.map(node => Number(node.dataset.key)), wanted)
    assert.equal(get('#links').hidden, ticket === undefined)
    if (ticket) assert.ok(get('#links .jump').textContent!.includes('#' + ticket))
  }
  const waiting = '#graph button[data-ticket="14"]'
  const running = '#graph button[data-ticket="13"]'
  const escape = (selector: string) => get(selector).dispatchEvent(
    new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  get(waiting).focus()
  expectSelection()
  escape(waiting)
  expectSelection()
  click(waiting)
  get('#overview').hidden = true
  escape('body')
  get('#overview').hidden = false
  get(waiting).dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  expectSelection(14)
  get(running).focus()
  expectSelection(14)
  click(waiting)
  expectSelection()
  click('#running .disclosure')
  expectSelection(13)
  click('#links .clear')
  expectSelection()
  click('#running .disclosure')
  click('#waiting article')
  expectSelection(14)
  click('#links .jump')
  expectSelection(14)
  escape('#waiting article')
  expectSelection()
  click(waiting)
  escape('#links .related')
  expectSelection()
  click(waiting)
  escape('#minutes')
  expectSelection(14)
  click('#links .related')
  expectSelection(13)
  escape('body')
  expectSelection()
  click(waiting)
  doc.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape' }))
  expectSelection()
  click(running)
  click('#running .disclosure')
  expectSelection()
  click(waiting)
  draw(machine('other'))
  expectSelection()
  draw(host)
  expectSelection(14)
  const jobs = host.snapshot!.jobs
  jobs.running.push(jobs.waiting.pop()!)
  draw(host)
  expectSelection(14)
  jobs.running.at(-1)!.pid++
  draw(host)
  expectSelection()
  click(waiting)
  get(waiting).focus()
  const ended = jobs.running.pop()!
  draw(host)
  expectSelection()
  assert.ok(!get('#graph').contains(doc.activeElement))
  jobs.waiting.push(ended)
  draw(host)
  expectSelection()
})

test('changing the graph keeps the selected job at its visible reading position', t => {
  const { doc, get, click } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const host = machine()
  draw(host)
  click('#graph button')
  const row = get('#running article')
  const main = get('main')
  const count = () => doc.querySelectorAll('#graph button').length
  row.getBoundingClientRect = () => new doc.defaultView!.DOMRect(0, count() * 30, 240, 40)
  main.scrollTop = 90
  const jobs = host.snapshot!.jobs
  jobs.waiting.push({ ...jobs.waiting[0], ticket: 15 })
  draw(host)
  assert.equal(main.scrollTop, 120)
  assert.ok(!get('#running .jobDetails').hidden)
  jobs.running.pop()
  draw(host)
  assert.ok(get('#links').hidden)
  assert.equal(main.scrollTop, 120)
})

test('the disclosure keeps its accessible state as the same job starts, independent of host and PID', t => {
  const { doc, get, click } = panelDOM(t)
  const draw = machineView(doc, unexpectedEdit, unexpectedEdit)
  const host = machine()
  const jobs = host.snapshot!.jobs
  draw(host)
  const toggle = get('#waiting .disclosure')
  assert.equal(toggle.getAttribute('aria-controls'), get('#waiting .jobBody').id)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.match(toggle.title, /#14 · Batch 14/)
  click('#waiting .disclosure')
  assert.match(toggle.getAttribute('aria-label')!, /#14 · Batch 14/)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  click('#waiting .help')
  assert.ok(!get('#waiting .helpText').hidden)
  draw(machine('other'))
  assert.ok(get('#waiting .jobDetails').hidden)
  assert.ok(get('#waiting .helpText').hidden)
  draw(host)
  assert.ok(!get('#waiting .jobDetails').hidden)
  jobs.running.push(jobs.waiting.pop()!)
  draw(host)
  const last = '#running article:last-child '
  assert.ok(!get(last + '.jobDetails').hidden)
  assert.ok(get('#running .jobDetails').hidden)
  jobs.running.at(-1)!.pid++
  draw(host)
  assert.ok(get(last + '.jobDetails').hidden)
  click(last + '.disclosure')
  const ended = jobs.running.pop()!
  draw(host)
  jobs.running.push(ended)
  draw(host)
  assert.ok(get(last + '.jobDetails').hidden)
})

test('selecting text and using card controls never toggles the details', t => {
  const { doc, click, get } = panelDOM(t)
  const draw = machineView(doc, () => {}, unexpectedEdit)
  draw(machine())
  click('#waiting .priority')
  click('#waiting .number')
  assert.ok(get('#waiting .jobDetails').hidden)
  const selection = doc.getSelection()!
  selection.selectAllChildren(get('#waiting .label'))
  click('#waiting article')
  assert.ok(get('#waiting .jobDetails').hidden)
  selection.removeAllRanges()
  click('#waiting article')
  click('#waiting .resources')
  assert.ok(!get('#waiting .jobDetails').hidden)
  click('#waiting .disclosure')
  assert.ok(get('#waiting .jobDetails').hidden)
})

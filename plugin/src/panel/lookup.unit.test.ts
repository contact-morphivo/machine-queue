import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { workspaceLookup } from './lookup.ts'
import { panelDOM } from './dom.fixture.ts'

const first = { name: 'Report <Q1>', host: 'Test host A' }
const second = { name: 'Check report', host: 'Test host B' }

test('only an explicit click copies the exact name, never the host or markup', async t => {
  const { get, doc, click } = panelDOM(t)
  const copies: string[] = []
  const writeText = async (value: string) => { copies.push(value) }
  Object.defineProperty(doc.defaultView!.navigator, 'clipboard', { value: { writeText } })
  const lookup = workspaceLookup(doc)
  const field = get('#workspaceName') as HTMLInputElement
  lookup.show(first)
  assert.ok(field.readOnly)
  assert.deepEqual(copies, [])
  field.setSelectionRange(1, 1)
  click('#workspaceName')
  assert.equal(field.selectionStart, 0)
  assert.equal(field.selectionEnd, first.name.length)
  click('#copyWorkspace')
  await Promise.resolve()
  assert.deepEqual(copies, [first.name])
  assert.equal(get('#copyWorkspace').textContent, 'Skopiowano nazwę')
  lookup.close()
  lookup.show(second)
  assert.equal(get('#copyWorkspace').textContent, 'Kopiuj nazwę')
  assert.equal(field.value, second.name)
})

test('a late clipboard result cannot update a different workspace and denied access keeps manual copy usable', async t => {
  const { get, doc, click } = panelDOM(t)
  const writes = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  let index = 0
  const writeText = () => writes[index++].promise
  Object.defineProperty(doc.defaultView!.navigator, 'clipboard', { value: { writeText } })
  const lookup = workspaceLookup(doc)
  lookup.show(first)
  click('#copyWorkspace')
  click('#copyWorkspace')
  lookup.close()
  lookup.show(second)
  writes[0].resolve()
  writes[1].reject(new Error('Denied'))
  await Promise.resolve()
  assert.equal(get('#copyWorkspace').textContent, 'Kopiuj nazwę')
  click('#copyWorkspace')
  writes[2].reject(new Error('Blocked'))
  await Promise.resolve()
  assert.match(get('#copyWorkspace').textContent!, /Ctrl\+C/)
  assert.ok(doc.activeElement === get('#workspaceName'))
  assert.equal((get('#workspaceName') as HTMLInputElement).selectionEnd, second.name.length)
})

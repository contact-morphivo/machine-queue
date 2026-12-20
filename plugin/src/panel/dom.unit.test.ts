import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { button, find, reconcile, reveal, write } from './dom.ts'
import { panelDOM } from './dom.fixture.ts'

test('keyed updates retain controls and text nodes through additions, reorders and removals', t => {
  const { get, doc } = panelDOM(t)
  const root = get('#workers')
  let clicks = 0
  const created: string[] = []
  const draw = (keys: string[]) => reconcile(root, keys, k => k,
    key => {
      created.push(key)
      return button(root, '', () => { clicks++ })
    }, write)
  draw(['a', 'b'])
  const first = get('#workers button')
  const text = first.firstChild
  first.click()
  draw(['b', 'a', 'c'])
  assert.deepEqual([...root.children].map(c => c.textContent), ['b', 'a', 'c'])
  draw(['a'])
  assert.deepEqual(created, ['a', 'b', 'c'])
  assert.equal(root.children.length, 1)
  assert.equal(first.firstChild, text)
  assert.equal(clicks, 1)
  get('#assignments').removeAttribute('open')
  reveal(first)
  assert.equal(doc.activeElement, first)
  assert.ok(get('#assignments').hasAttribute('open'))
  assert.throws(() => find(doc, '#unknown'), /Missing/)
})

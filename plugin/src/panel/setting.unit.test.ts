import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { panelDOM } from './dom.fixture.ts'
import { find } from './dom.ts'
import { machine } from '../queue.fixture.ts'
import { whole, settingForm } from './setting.ts'

test('whole numbers reject unexpected formats and controls pin edits across a settings revision', ctx => {
  const { doc, get } = panelDOM(ctx)
  const host = machine()
  Object.assign(host.snapshot!.status, { instance: 'old', revision: 1 })
  const box = find<HTMLDetailsElement>(doc, '#headroom')
  const input = find<HTMLInputElement>(box, 'input')
  const show = settingForm(box, async () => assert.fail('Unexpected write'), () => {}, {
    value: () => 10, read: () => whole(input), fill: n => { input.value = String(n) },
    error: () => '', same: (a, b) => a === b,
    change: (previous, reminder_minutes) => ({ action: 'reminder', previous, reminder_minutes })
  })
  show(host)
  for (const [value, expected] of [[' 8 ', 8], ['0', 0], ['+5', NaN], ['', NaN], ['0x10', NaN]] as const) {
    input.value = value
    assert.equal(whole(input), expected)
  }
  input.value = '15'
  input.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }))
  host.snapshot!.status.revision = 2
  show(host)
  assert.ok(get('#keepAlert').textContent)
  assert.ok(find<HTMLButtonElement>(box, 'button[type=submit]').disabled)
})

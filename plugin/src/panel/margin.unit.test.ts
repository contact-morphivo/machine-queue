import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { machine, job } from '../queue.fixture.ts'
import type { Update } from '../protocol.ts'
import { panelDOM } from './dom.fixture.ts'
import { find } from './dom.ts'
import { marginEditor, marginPreferences, marginText, rangeText } from './margin.ts'

const defaults = { percent: 20, minimum_seconds: 30 }

test('a ticket keeps its exact saved option even when an edited duration is converted to minutes', ctx => {
  const { doc, get } = panelDOM(ctx)
  const fields = marginEditor(doc)
  const option = find<HTMLSelectElement>(doc, '#marginUnit')
  const amount = find<HTMLInputElement>(doc, '#marginAmount')
  fields.load(job)
  assert.ok(get('#marginFields').hidden)
  assert.deepEqual(fields.read(80), {})
  fields.load(job, defaults)
  assert.ok(amount.disabled)
  assert.match(get('#marginHelp').textContent!, /20%.*30 s/)
  assert.deepEqual(fields.read(80), { uncertainty: null, previous_uncertainty: null })
  option.value = '%'
  option.dispatchEvent(new doc.defaultView!.Event('change'))
  assert.ok(!amount.disabled)
  for (const invalid of ['101', '-1', '1.1', 'NaN']) {
    amount.value = invalid
    assert.equal(fields.read(120), undefined)
  }
  amount.value = '0'
  assert.deepEqual(fields.read(120), { uncertainty: '0%', previous_uncertainty: null })
  const data = { ...job, uncertainty: '30%', uncertainty_seconds: 36, estimate_min_seconds: 84, estimate_max_seconds: 156 }
  fields.load(data, defaults)
  assert.equal(option.value, '%')
  assert.equal(amount.value, '30')
  assert.equal(marginText(data), '±30%')
  assert.match(rangeText(data), /1:24.*2:36/)
  assert.equal(rangeText(job), '')
  assert.equal(marginText(job), '')
  assert.equal(marginText({ ...job, uncertainty_seconds: 30 }), '±30 s')
  fields.load({ ...job, uncertainty: '40s' }, defaults)
  assert.equal(option.value, 's')
  assert.equal(amount.value, '40')
  assert.deepEqual(fields.read(null), { uncertainty: null, previous_uncertainty: '40s' })
  assert.deepEqual(fields.read(75), { uncertainty: '40s', previous_uncertainty: '40s' })
  fields.load(job)
  assert.deepEqual(fields.read(75), {})
})

test('per-machine preferences edit only changed hosts and pin the original value and service revision', async ctx => {
  const { doc, get } = panelDOM(ctx)
  const a = machine('local')
  const b = machine()
  const old = machine('legacy')
  const writes: Update[] = []
  let failed = true
  const edit = marginPreferences(doc, () => [a, b, old], async change => {
    writes.push(change)
    if (failed && change.machine === 'peer') return { ok: false, message: 'Conflict' }
    return { ok: true }
  })
  edit.load()
  assert.ok(get('#marginSettings').hidden)
  Object.assign(a.snapshot!.status, { uncertainty_defaults: defaults, mode: 'priority', instance: 'v1', revision: 4,
    uncertainty_author: 'Pat', uncertainty_at: 300 })
  Object.assign(b.snapshot!.status, { uncertainty_defaults: defaults, mode: 'priority' })
  old.snapshot = null
  b.error = 'Offline'
  edit.load()
  assert.match(get('#marginRows').textContent!, /Mac.*Pat.*Windows/s)
  const fields = () => [...doc.querySelectorAll<HTMLInputElement>('#marginRows input')]
  assert.equal(fields().length, 4)
  assert.ok(fields()[2].disabled)
  delete b.error
  edit.load()
  assert.equal(await edit.apply(), '')
  assert.equal(writes.length, 0)
  const [percent, , peer, minimum] = fields()
  percent.value = '25'
  minimum.value = '-2'
  assert.match(await edit.apply(), /Windows/)
  assert.equal(writes.length, 0)
  minimum.value = '15'
  peer.value = '0'
  assert.match(await edit.apply(), /Windows.*Conflict/)
  assert.deepEqual(writes, [{ machine: a.id, change: { action: 'uncertainty', instance: 'v1', revision: 4,
    previous: defaults, uncertainty_defaults: { percent: 25, minimum_seconds: 30 } } },
  { machine: b.id, change: { action: 'uncertainty', previous: defaults,
    uncertainty_defaults: { percent: 0, minimum_seconds: 15 } } }])
  failed = false
  assert.equal(await edit.apply(), '')
  assert.equal(writes.length, 3)
})

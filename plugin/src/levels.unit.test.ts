import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { levels, label, priorityInfo } from './levels.ts'
import { setLanguage } from './messages.ts'

test('the three defaults are localized and other numeric priorities retain their identity', () => {
  setLanguage('pl')
  assert.deepEqual(levels().map(l => l.name), ['Niski', 'Normalny', 'Wysoki'])
  setLanguage('en')
  assert.equal(label(levels(), 0), 'Normal')
  assert.equal(label(levels(), 4), 'Unlisted · 4')
  assert.equal(label(levels(), 8), 'Unlisted · 8')
  assert.equal(label(levels('1=First,8=Immediate'), 8), 'Immediate')
  assert.equal(label(levels('1=First,8=Immediate'), 4), 'Unlisted · 4')
  assert.equal(label(levels(), null), '—')
})

test('compact priorities show the assigned number even without a configured name', () => {
  setLanguage('en')
  assert.equal(priorityInfo(levels(), 0).code, 'Normal')
  assert.equal(priorityInfo(levels('0=Routine'), 0).code, 'Routine')
  assert.equal(priorityInfo(levels('2=Fast'), 0).code, '0')
  assert.equal(priorityInfo(levels(), 4).code, '+4')
  assert.equal(priorityInfo(levels(), 0).title, 'Base priority 0 · Normal')
  assert.equal(priorityInfo(levels(), -1).code, '-1')
  assert.equal(priorityInfo(levels(), 5).title, 'Base priority 5')
  assert.equal(priorityInfo([], null).code, '—')
  const score = priorityInfo(levels(), 4, { priority_bonus: 10, effective_priority: 14 })
  assert.match(score.title, /Base priority 4.*4 \+ 10.*14/)
  assert.equal(score.code, '+4')
  assert.equal(priorityInfo([], null).title, 'Priority unavailable')
  setLanguage('pl')
  assert.equal(priorityInfo(levels('4=Pilny'), 4).title, 'Priorytet bazowy 4 · Pilny')
  assert.equal(priorityInfo(levels(), null).title, 'Brak danych o priorytecie')
  setLanguage('en')
})

test('custom level names are literal, unique and configurable in count and value', () => {
  const values = levels('-5=slow, 0=run, 3=fast, 40=Pilne')
  assert.equal(values.length, 4)
  assert.equal(label(values, 40), 'Pilne')
  for (const spec of ['x', '1=A,1=B', '0=A,1=A', '1.2=A', '1234567890=A', '3=  ', 'a=4']) {
    assert.deepEqual(levels(spec), [])
  }
})

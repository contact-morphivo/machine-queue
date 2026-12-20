import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { Window } from 'happy-dom'
import { text } from '../../tools/shared.mjs'
import { scenes } from './scenes.mjs'
import { mount } from './player.mjs'

const start = Date.UTC(2026, 2, 3, 9) / 1000

function player(t) {
  const view = new Window({ settings: { disableJavaScriptEvaluation: true, disableCSSFileLoading: true } })
  t.after(() => view.close())
  const doc = view.document
  doc.write(text(new URL('./index.html', import.meta.url)).replace('<script>/* player */</script>', ''))
  const get = selector => doc.querySelector(selector)
  const job = { actor: 'mira', ticket: 1, display_name: 'Cover', dispatchId: 'ctx_mira' }
  const host = {
    id: 'Beacon', name: 'Beacon', spaces: [{ id: 'demo-mira', name: 'studio', path: 'studio' }],
    workers: [{ agent: 'mira', dispatchId: job.dispatchId, path: 'studio' }],
    snapshot: { status: { sampled_at: start }, reviews: [], jobs: { running: [], waiting: [] }, history: [] }
  }
  const frames = Object.fromEntries(Object.keys(scenes).map(step => [step, [structuredClone(host)]]))
  frames.question[0].snapshot.reviews = [{ ...job, requester: job.actor, question: 'Blue?' }]
  frames.question[0].snapshot.jobs.waiting = [job]
  frames.history[0].snapshot.history = [job]
  get('#data').textContent = JSON.stringify({ frames })
  let pending
  let focus
  const clock = {
    setTimeout(fn) { pending = fn; return 1 },
    clearTimeout() { pending = undefined }
  }
  mount(doc, clock, (_rows, _scene, _language, open) => { focus = open })
  const select = (selector, value) => {
    get(selector).value = value
    get(selector).dispatchEvent(new view.Event('change'))
  }
  return {
    get, select, click: selector => get(selector).click(), step: () => get('#index').value,
    tick: () => pending?.(), open: workspace => focus({ machine: 'Beacon', workspace }),
    key: key => doc.body.dispatchEvent(new view.KeyboardEvent('keydown', { key, bubbles: true }))
  }
}

test('replay keeps the selected step on translation, supports jumps and stops at history', t => {
  const { get, click, step, key, select, tick } = player(t)
  assert.equal(get('#clock').textContent, '09:00')
  assert.ok(get('#back').disabled)
  key('ArrowRight')
  assert.equal(step(), 'question')
  select('#language', 'pl')
  assert.equal(get('h1').textContent, scenes.question.pl[0])
  key('ArrowLeft')
  assert.equal(step(), 'parallel')
  click('#play')
  tick()
  assert.equal(step(), 'question')
  click('#play')
  tick()
  assert.equal(step(), 'question')
  select('#index', 'recovery')
  click('#play')
  tick()
  tick()
  assert.equal(step(), 'history')
  assert.equal(get('#roster div').dataset.state, 'done')
  click('#next')
  assert.equal(step(), 'parallel')
  click('#steps button:last-child')
  assert.equal(step(), 'history')
})

test('the simulated workspace pauses playback and a human response releases the next scene', async t => {
  const { get, click, tick, step, open } = player(t)
  click('#play')
  tick()
  assert.equal(get('#roster div').dataset.state, 'review')
  assert.ok(!(await open('unknown')).ok)
  assert.ok(!get('#workspace').open)
  assert.ok((await open('demo-mira')).ok)
  assert.ok(get('#workspace').open)
  assert.equal(get('#question').textContent, 'Blue?')
  assert.match(get('#tasks').textContent, /#1.*Cover/)
  tick()
  assert.equal(step(), 'question')
  click('#answer')
  assert.ok(!get('#workspace').open)
  assert.equal(step(), 'decision')
})

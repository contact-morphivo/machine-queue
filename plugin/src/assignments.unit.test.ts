import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { assignments, annotate, humanStep, requests, reviewTarget } from './assignments.ts'
import { setLanguage } from './messages.ts'
import { job, machine, worker } from './queue.fixture.ts'

const dispatchId = 'ctx_0123456789ab'
test('only explicit human steps signal a future check, independently of access and titles', () => {
  setLanguage('en')
  const m = machine()
  const s = m.snapshot!
  const item = s.jobs.waiting[0]
  item.label = 'Manual review'
  assert.equal(humanStep(s, item, false), undefined)
  item.window = true
  item.class = 'window'
  item.exclusive = true
  assert.equal(humanStep(s, item, false), undefined)
  item.manual = true
  const planned = humanStep(s, item, false)!
  assert.ok(planned.planned)
  assert.doesNotMatch(planned.question, /in progress/)
  assert.match(planned.impact, /new jobs/i)
  item.window = false
  item.exclusive = false
  item.human_prompt = { en: 'Check the preview.' }
  assert.equal(humanStep(s, item, false)?.question, item.human_prompt.en)
  assert.match(humanStep(s, item, false)!.impact, /exclusive/i)
  assert.deepEqual(requests(m), [])
  s.jobs.running.push(s.jobs.waiting.pop()!)
  item.state = 'granted'
  assert.ok(humanStep(s, item, true)!.planned)
  assert.deepEqual(requests(m), [])
  item.state = 'running'
  item.retry_state = 'waiting'
  assert.ok(humanStep(s, item, true)!.planned)
  assert.deepEqual(requests(m), [])
  item.retry_state = 'running'
  assert.ok(!humanStep(s, item, true)!.planned)
  assert.equal(requests(m).length, 1)
  item.state = 'fencing'
  assert.equal(humanStep(s, item, true), undefined)
  item.state = 'uncertain'
  assert.equal(humanStep(s, item, true), undefined)
  item.state = 'running'
  item.alive = false
  assert.equal(humanStep(s, item, true), undefined)
})

test('a ticketed review takes precedence while a separate question stays in the inbox', () => {
  const m = machine()
  const s = m.snapshot!
  const item = s.jobs.running[0]
  item.dispatchId = dispatchId
  const review = { id: 'check', question: 'Does the sample match?', impact: 'Blocks export', requester: 'Editor', dispatchId }
  s.reviews = [review]
  assert.equal(humanStep(s, item, true), undefined)
  item.manual = true
  s.reviews.push({ ...review, id: 'ready', ticket: item.ticket })
  assert.equal(humanStep(s, item, true)?.question, review.question)
  assert.deepEqual(requests(m), s.reviews)
})

test('only running manual jobs add reminders and keep their policy, owner and actual dependent tickets', () => {
  const m = machine()
  const s = m.snapshot!
  const active = s.jobs.running[0]
  setLanguage('pl')
  assert.deepEqual(requests(m), [])
  s.jobs.waiting[0].manual = true
  assert.deepEqual(requests(m), [])
  Object.assign(active, { window: true, exclusive: true, manual: true })
  m.worktrees[active.ticket] = worker.path
  const manual = requests(m)[0]
  assert.equal(manual.dispatchId, worker.dispatchId)
  assert.match(manual.impact, /#14/)
  assert.match(manual.question, /ręczny/)
  assert.equal(manual.ticket, active.ticket)
  s.jobs.waiting[0].alive = false
  active.window = false
  active.exclusive = false
  active.human_prompt = { en: 'Check the plan', pl: 'Sprawdź plan' }
  active.display_name = 'Plan'
  m.workers.push({ ...worker, dispatchId })
  const shared = requests(m)[0]
  assert.equal(shared.dispatchId, undefined)
  assert.equal(shared.requester, '#13 · Plan')
  assert.equal(shared.question, 'Sprawdź plan')
  assert.doesNotMatch(shared.impact, /#14/)
  assert.match(shared.impact, /wyłączność/)
  active.dispatchId = dispatchId
  active.exclusive = true
  delete active.human_prompt.pl
  const locked = requests(m)[0]
  assert.equal(locked.question, 'Check the plan')
  assert.equal(locked.dispatchId, dispatchId)
  assert.equal(locked.impact, manual.impact.split(' · ')[0])
  s.reviews = [{ id: 'm', requester: 'Alice', question: 'Ok?', impact: 'No holds' }]
  assert.equal(requests(m).length, 2)
  active.alive = false
  assert.deepEqual(requests(m), s.reviews)
  assert.deepEqual(requests({ ...m, snapshot: null }), [])
  setLanguage('en')
})
test('a human request can open only the unique live assignment and matching sidebar row on its machine', () => {
  const m = machine()
  m.workers = [{ ...worker, dispatchId }]
  const space = { id: 'win', hostId: 'runtime:peer', name: 'Rain timing', path: worker.path }
  assert.equal(reviewTarget(m, dispatchId), undefined)
  m.spaces = [space]
  assert.equal(reviewTarget(m, dispatchId)?.id, space.id)
  assert.equal(reviewTarget(m, undefined), undefined)
  assert.equal(reviewTarget(m, 'other'), undefined)
  // A request about a ticket links only to the worker whose worktree runs that ticket.
  m.worktrees = { 7: 'another/tree' }
  assert.equal(reviewTarget(m, dispatchId, 7), undefined)
  m.worktrees = { 7: worker.path }
  assert.equal(reviewTarget(m, dispatchId, 7)?.id, space.id)
  assert.equal(reviewTarget(m, dispatchId, 8)?.id, space.id)
  m.spaces.push({ ...space, id: 'second' })
  assert.equal(reviewTarget(m, dispatchId), undefined)
  m.spaces.pop()
  m.workers.push({ ...worker, dispatchId, path: 'elsewhere' })
  assert.equal(reviewTarget(m, dispatchId), undefined)
})

test('a trailing worker annotation carries an optional runtime and preserves the visible label', () => {
  const declared = { ...job, label: job.label + ' [omq:' + dispatchId + ':180] [game]' }
  assert.deepEqual(annotate(declared), { ...job, label: job.label + ' [game]', dispatchId, estimate_seconds: 180 })
  assert.equal(annotate({ ...declared, estimate_seconds: 41 }).estimate_seconds, 41)
  assert.equal(annotate({ ...declared, estimate_seconds: null }).estimate_seconds, null)
  assert.equal(annotate({ ...declared, label: declared.label + ' [window]' }).label, job.label + ' [game] [window]')
  assert.deepEqual(annotate({ ...job, label: job.label + ' [omq:' + dispatchId + ']' }), { ...job, dispatchId })
  assert.equal(annotate(job), job)
  for (const label of ['[omq:ctx_0123456789ab:4]', 'test [omq:ctx_0123456789ab:0]', 'test [omq:x:15]',
    'test [omq:ctx_0123456789ab:5] other', 'malicious [omq:ctx_<img>:6]']) {
    assert.equal(annotate({ ...job, label }).label, label)
  }
})

test('an explicit dispatch works before a worktree is known and never falls back to another worker', () => {
  const host = machine()
  const claimed = { ...job, dispatchId }
  const exact = { ...worker, dispatchId }
  host.workers.push(exact)
  assert.deepEqual(assignments(host, job), [worker, exact])
  assert.deepEqual(assignments(host, claimed), [exact])
  host.worktrees = {}
  assert.deepEqual(assignments(host, claimed), [exact])
  host.worktrees[job.ticket] = '/different'
  assert.deepEqual(assignments(host, claimed), [])
  assert.deepEqual(assignments(machine('local'), claimed), [])
})

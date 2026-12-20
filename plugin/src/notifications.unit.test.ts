import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { machine } from './queue.fixture.ts'
import { desktop } from './notifications.fixture.ts'
import { notifications } from './notifications.ts'
import { setLanguage } from './messages.ts'
import { requests } from './assignments.ts'

const review = { id: 'check-1', question: 'Approve the draft?', requester: 'Review team', impact: 'Next export' }

function manual(id = 'peer') {
  const host = machine(id)
  Object.assign(host.snapshot!.jobs.running[0], {
    manual: true, window: true, display_name: 'Check the lighting', run_label: 'Sunrise\n  •  camera 2'
  })
  return host
}

test('an automatic replay never sends an invitation, even with old type metadata', async () => {
  const desk = desktop()
  const notify = notifications(desk.api)
  const host = manual()
  const job = host.snapshot!.jobs.running[0]
  Object.assign(job, { class: 'manual', human_prompt: { en: 'Review' }, can_end_manual: true })
  delete job.manual
  await notify([host])
  job.manual = false
  await notify([host])
  assert.deepEqual(desk.messages, [])
  job.manual = true
  await notify([host])
  assert.equal(desk.messages.length, 1)
})

test('one notification per ticket across overlapping snapshots, disconnects, settings changes and restart', async () => {
  const desk = desktop()
  const notify = notifications(desk.api)
  const host = manual()
  await Promise.all([notify([host]), notify([host])])
  assert.deepEqual(desk.messages, [{
    title: 'Windows · Check the lighting', body: 'Needs you · #13\nSunrise • camera 2'
  }])
  assert.doesNotMatch(JSON.stringify(desk.options.stored), /Windows|lighting|camera/)
  await notify([{ ...host, error: 'Offline' }])
  await notify([])
  host.snapshot!.reviews = [{ ...review, ticket: 13 }]
  await notifications(desk.api)([host, manual('local')])
  assert.equal(desk.messages.length, 2)
  assert.match(desk.messages[1].title, /^Mac/)
})

test('only actionable work is eligible, including a decision before admission and a standalone question', async () => {
  const desk = desktop()
  const notify = notifications(desk.api)
  const host = manual()
  const snapshot = host.snapshot!
  const job = snapshot.jobs.running[0]
  snapshot.jobs.waiting[0].manual = true
  for (const state of ['granted', 'uncertain', 'fencing'] as const) {
    job.state = state
    await notify([host])
  }
  job.state = 'running'
  job.retry_state = 'waiting'
  await notify([host])
  job.retry_state = null
  job.alive = false
  await notify([host])
  job.alive = true
  await notify([{ ...host, error: 'disconnected' }, machine('local')])
  assert.equal(desk.messages.length, 0)
  snapshot.reviews = [{ ...review, ticket: 14 }, { ...review, id: 'other' }]
  snapshot.jobs.running = []
  setLanguage('pl')
  try {
    await notify([host])
    assert.deepEqual(desk.messages, [
      { title: 'Windows · Batch 14', body: 'Czeka na mnie · #14' },
      { title: 'Windows · Review team', body: 'Czeka na mnie\nApprove the draft?' }
    ])
  } finally { setLanguage('en') }
  snapshot.jobs.running = snapshot.jobs.waiting
  snapshot.jobs.waiting = []
  await notify([host])
  assert.equal(desk.messages.length, 2)
})

test('muting does not build a backlog, a peer without permission stays quiet and new reviews still work', async () => {
  const desk = desktop()
  const host = manual()
  const notify = notifications(desk.api)
  desk.options.enabled = false
  await notify([host])
  desk.options.enabled = true
  await notify([host])
  assert.equal(desk.messages.length, 0)
  const peer = desktop()
  peer.capabilities.length = 0
  await notifications(peer.api)([host])
  assert.equal(peer.options.stored, null)
  host.snapshot!.reviews = [review]
  await notify([host])
  assert.equal(desk.messages.length, 1)
})

test('a failed store is retried, a refused or uncertain desktop delivery never spams a user', async () => {
  const desk = desktop()
  const host = manual()
  const notify = notifications(desk.api)
  desk.options.reject = 'storage.set'
  await notify([host])
  assert.equal(desk.messages.length, 0)
  desk.options.reject = 'notifications.show'
  await notify([host])
  desk.options.reject = ''
  desk.options.delivered = false
  await notify([host, manual('local')])
  await notify([host, manual('local')])
  assert.equal(desk.messages.length, 1)
  assert.equal(desk.logs.length, 3)
})

test('a closing worker cannot post from a pending sample', async () => {
  const desk = desktop()
  const notify = notifications(desk.api, () => false)
  await notify([manual()])
  let running = true
  desk.api.settings.get = async () => { running = false; return {} }
  await notifications(desk.api, () => running)([manual()])
  assert.equal(desk.messages.length, 0)
  assert.equal(desk.options.stored, null)
})

test('new arrivals during settings reads are not marked as sent and vanished jobs stay silent', async () => {
  const desk = desktop()
  desk.options.stored = [null, 1, 'old']
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  desk.api.settings.get = async () => { started.resolve(); await resume.promise; return {} }
  const notify = notifications(desk.api)
  const before = notify([manual()])
  await started.promise
  const local = manual('local')
  local.snapshot!.jobs.running[0].run_label = '  '
  const next = notify([local])
  resume.resolve()
  await Promise.all([before, next])
  assert.deepEqual(desk.messages, [{ title: 'Mac · Check the lighting', body: 'Needs you · #13' }])
  assert.deepEqual((desk.options.stored as string[]).slice(0, -1), ['old'])
})

test('a ticketed request may outlive the job row and still shows its question', async () => {
  const desk = desktop()
  const host = machine()
  host.snapshot!.reviews = [{ ...review, ticket: 99 }]
  await notifications(desk.api)([host])
  assert.deepEqual(desk.messages, [{ title: 'Windows · Review team', body: 'Needs you · #99\nApprove the draft?' }])
})

test('a ticket with both a manual window and a worker question has one inbox entry and one alert', async () => {
  const desk = desktop()
  const host = manual()
  const queue = host.snapshot!
  queue.reviews = [{ ...review, ticket: queue.jobs.running[0].ticket }]
  assert.equal(requests(host).length, 1)
  const notify = notifications(desk.api)
  await notify([host])
  queue.reviews = []
  await notify([host])
  assert.equal(desk.messages.length, 1)
  assert.match(desk.messages[0].body, /Sunrise/)
})

test('a burst of requests shows a few notifications and one summary, and every one is stored as seen', async () => {
  setLanguage('en')
  const desk = desktop()
  const notify = notifications(desk.api)
  const host = machine()
  host.snapshot!.reviews = Array.from({ length: 40 }, (_, i) => ({ ...review, id: 'burst-' + i }))
  await notify([host])
  assert.equal(desk.messages.length, 4)
  assert.equal(desk.messages[3].body, '37 more need you. Open the queue panel.')
  await notify([host])
  assert.equal(desk.messages.length, 4)
  assert.equal((desk.options.stored as string[]).length, 40)
})

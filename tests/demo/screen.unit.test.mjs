import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { localMorning } from './screen.mjs'

test('presenters see the same local morning without changing runtime, margins or the recording', t => {
  const utc = Date.UTC(2026, 2, 3, 9) / 1000
  const seconds = 60
  const status = { sampled_at: utc, forecast_end: utc + 18 * seconds, first_shared_start: null }
  const job = { since: utc + 8 * seconds, estimated_end: status.forecast_end, estimate_seconds: 10 * seconds,
    attempt_since: utc + 8 * seconds, uncertainty_seconds: seconds, ticket: 3 }
  const frames = { parallel: [{ snapshot: { status, job } }] }
  const original = process.env.TZ
  t.after(() => {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  })
  for (const zone of ['America/New_York', 'Europe/Warsaw', 'Asia/Kolkata', 'Pacific/Auckland']) {
    process.env.TZ = zone
    const sample = localMorning(frames).parallel[0].snapshot
    assert.equal(new Date(sample.status.sampled_at * 1000).getHours(), 9)
    assert.equal(sample.status.first_shared_start, null)
    assert.equal(sample.job.estimated_end, sample.status.forecast_end)
    assert.equal(sample.job.since, sample.job.attempt_since)
    assert.equal(sample.job.estimated_end - sample.job.since, sample.job.estimate_seconds)
    assert.equal(sample.job.uncertainty_seconds, seconds)
    assert.equal(sample.job.ticket, job.ticket)
  }
  assert.equal(status.sampled_at, utc)
  assert.equal(job.since, utc + 8 * seconds)
})

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execute, output, python } from '../../tools/shared.mjs'

const minute = 60
const tickets = jobs => jobs.map(j => j.ticket)
const recording = () => JSON.parse(execute(python, ['-B', '-m', 'tests.demo.record']).stdout)

test('four agents share two queues from the first grant through review, restart and history', async t => {
  const story = recording()
  const at = (step, machine = 'Atlas') => story[step][machine]
  const start = at('parallel')
  const origin = start.status.sampled_at
  assert.deepEqual(tickets(start.jobs.running), [1, 2])
  assert.deepEqual(tickets(start.jobs.waiting), [3])
  assert.equal(start.status.queue_cores, 8)
  assert.equal(start.status.ram_floor_gb, 4)
  assert.ok(start.status.cpu.usage > at('history').status.cpu.usage)
  assert.ok(start.status.free_ram_gb < at('history').status.free_ram_gb)
  assert.equal(start.forecast.forecast_seconds, 14 * minute)
  assert.ok(start.graph.edges.some(edge => edge.from === 3 && edge.kind === 'order'))
  assert.equal(at('question', 'Beacon').reviews.length, 1)
  assert.equal(at('question', 'Beacon').jobs.running.length, 0)
  assert.equal(at('question', 'Beacon').reviews[0].ticket, 1)
  assert.equal(at('question', 'Beacon').reviews[0].requester, 'mira')
  assert.deepEqual(tickets(at('decision').jobs.running), [1])
  assert.deepEqual(at('decision').jobs.waiting[0].waits_for, [1])
  const approved = at('decision', 'Beacon')
  assert.deepEqual(approved.reviews, [])
  assert.deepEqual(tickets(approved.jobs.running), [1])
  assert.equal(approved.status.mode, 'priority')
  assert.ok(approved.graph.edges.some(edge => edge.from === 2 && edge.to === 1 && edge.kind === 'logical'))
  assert.equal(approved.jobs.waiting[0].priority, 1)
  assert.ok(approved.jobs.waiting[0].estimated_start < approved.jobs.waiting[1].estimated_start)
  const shortest = at('shortest', 'Beacon')
  assert.equal(shortest.status.mode, 'shortest')
  assert.equal(at('shortest').status.mode, 'priority')
  assert.deepEqual(tickets(shortest.jobs.running), [3])
  assert.deepEqual(tickets(shortest.jobs.waiting), [2])
  const run = at('exclusive').jobs.running
  assert.deepEqual(tickets(run), [3])
  assert.equal(run[0].exclusive, true)
  assert.equal(run[0].since, origin + 8 * minute)
  const slow = at('progress')
  assert.equal(slow.jobs.running[0].progress.done, 20)
  assert.equal(slow.forecast.forecast_end, origin + 14 * minute)
  const revised = at('revision')
  assert.equal(revised.forecast.forecast_end, origin + 18 * minute)
  assert.equal(revised.jobs.running[0].uncertainty_seconds, minute)
  const restored = at('recovery')
  assert.notEqual(restored.status.instance, revised.status.instance)
  assert.equal(restored.jobs.running[0].attempt, 1)
  assert.equal(restored.jobs.running[0].progress.done, 40)
  assert.equal(restored.jobs.running[0].since, run[0].since)
  assert.equal(restored.forecast.forecast_end, revised.forecast.forecast_end)
  const final = at('history')
  for (const host of Object.values(story.history)) {
    assert.deepEqual(host.jobs, { running: [], waiting: [] })
    assert.deepEqual(tickets(host.history).sort(), [1, 2, 3])
    assert.ok(host.history.every(job => job.outcome === 'succeeded' && job.attempt === 1))
  }
  const measurement = final.history.find(j => j.ticket === 3)
  assert.equal(measurement.initial_seconds, 6 * minute)
  assert.equal(measurement.runtime_seconds, 10 * minute)
  assert.equal(measurement.wait_seconds, 8 * minute)
  assert.equal(measurement.within_initial_estimate, false)
  assert.equal(final.history.filter(j => j.within_initial_estimate).length, 2)

  const { replay } = await import('./replay.mjs')
  const html = await replay(t, story)
  mkdirSync(output, { recursive: true })
  const file = join(output, 'demo.html')
  writeFileSync(file, html)
  t.diagnostic('Open ' + file)
})

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { audit, changes, problems, tighten, totals } from './ratchet.mjs'

const baseline = {
  functionLimit: 15, changedLines: 90, fastMilliseconds: 60_000,
  max: { complexity: 13, clones: 1 },
  coverage: { all: { lines: 85, branches: 70 }, runtime: { lines: 80, branches: 65 } }
}
const measured = {
  max: { complexity: 12, clones: 0 },
  coverage: { all: { lines: 95, branches: 80 }, runtime: { lines: 90, branches: 66 } },
  changedLines: 90, fastMilliseconds: 1000
}

test('zero-context diffs track all added ranges, ignore deletions and include untracked files', () => {
  const match = changes('+++ b/plugin/src/foo.ts\n@@ -0,0 +1,2 @@\n+one\n+two\n@@ -9 +11 @@\n+new\n' +
    '+++ b/y\n@@ -1,2 +0,0 @@\n+++ /dev/null\n', ['extra.ts'])
  assert.ok(match('plugin/src/foo.ts', 2))
  assert.ok(match('plugin/src/foo.ts', 11))
  assert.ok(!match('plugin/src/foo.ts', 3))
  assert.ok(!match('y', 1))
  assert.ok(match('extra.ts', 33))
  assert.ok(!match('other', 11))
})

test('line and branch coverage are weighted by executable locations, with a separate changed-line floor', () => {
  const report = totals([
    { path: 'a', component: 'runtime', lines: [[1, true], [2, false]], branches: [false, true] },
    { path: 'b', component: 'panel', lines: [[1, true]], branches: [] }
  ], (path, line) => path === 'a' && line === 2)
  assert.deepEqual(report.coverage.all, { lines: 66.66, branches: 50 })
  assert.equal(report.coverage.runtime.lines, 50)
  assert.equal(report.coverage.panel.branches, 100)
  assert.equal(report.changedLines, 0)
  assert.deepEqual(report.missed, ['a:2'])
  assert.equal(totals([], () => false).changedLines, 100)
})

test('tighten only raises floors and lowers ceilings, even on bad measurements', () => {
  assert.deepEqual(problems(baseline, measured), [])
  const strict = tighten(baseline, measured)
  assert.deepEqual(strict.max, measured.max)
  assert.deepEqual(strict.coverage, measured.coverage)
  assert.equal(strict.functionLimit, 15)
  assert.deepEqual(tighten(strict, { ...measured, ...baseline }), strict)
  assert.deepEqual(audit(baseline, strict), [])
  assert.ok(audit(strict, baseline).length >= 5)
  assert.ok(audit(strict, { ...strict, coverage: { all: strict.coverage.all } }).length)
  assert.ok(audit(strict, { ...strict, max: { complexity: 12 } }).length)
  assert.ok(audit(strict, { ...strict, changedLines: 85 }).length)
})

test('the gate rejects missing thresholds, regressions, uncovered changes and slow tests', () => {
  const changed = { ...measured, changedLines: 89.99, fastMilliseconds: 60_000,
    max: { complexity: 16, clones: 0 }, coverage: { all: { lines: 84, branches: 70 } } }
  const failures = problems(baseline, changed)
  for (const name of ['complexity', 'fastMilliseconds', 'changedLines', 'all.lines', 'runtime']) {
    assert.ok(failures.some(message => message.includes(name)), name)
  }
  assert.ok(problems({ ...baseline, max: { clones: 1 } }, measured).length)
  assert.ok(problems({ ...baseline, coverage: { all: baseline.coverage.all } }, measured).length)
  assert.ok(problems(baseline, { ...measured, max: { complexity: NaN, clones: 0 } }).length)
})

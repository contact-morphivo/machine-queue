import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { covered, pythonMetrics } from './metrics.mjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { component, production } from './shared.mjs'

test('the executable walkthrough has a separate test selector and stays outside production', () => {
  for (const file of ['tests/demo/player.component.test.mjs', 'tests/demo/lab.integration.test.py']) {
    assert.equal(component(file), 'demo')
    assert.ok(!production(file))
  }
})

test('service modules join their component checks with test evidence kept outside production', () => {
  for (const [file, bucket] of Object.entries({ admission: 'admission', blocks: 'admission', store: 'sqlite', cli: 'cli',
    runner: 'supervisor', daemon: 'daemon', httpd: 'api', mcp: 'api' })) {
    assert.ok(production(`omq/${file}.py`))
    assert.equal(component(`omq/${file}.py`), bucket)
    assert.equal(component(`tests/${file}.unit.test.py`), bucket)
    assert.ok(!production(`tests/${file}.unit.test.py`))
  }
})

test('Python checks named constants, dead declarations, magic values and test-only calls', t => {
  const temp = mkdtempSync(join(tmpdir(), 'omq-python-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const file = join(temp, 'snippet.py')
  const tests = join(temp, 'snippet.unit.test.py')
  writeFileSync(file, 'PORT=8100\nAGAIN=8100\ndef unused():return 11\ndef only_test():pass\ndef live():pass\nlive()\n')
  writeFileSync(tests, 'only_test()')
  const result = pythonMetrics([file], [tests])
  assert.match(result.deadCode[0], /unused/)
  assert.match(result.testOnly[0], /only_test/)
  assert.equal(result.magicNumbers.length, 1)
  assert.equal(result.duplicateConstants.length, 1)
  writeFileSync(file, 'NEGATIVE=-32000\nALIAS=-32000\nPOSITIVE=32000\ndef live():return -42\nlive()\n')
  const signed = pythonMetrics([file], [tests])
  assert.equal(signed.duplicateConstants.length, 1)
  assert.equal(signed.magicNumbers.length, 1)
  assert.match(signed.magicNumbers[0], /42/)
})

test('an absent coverage file or uncalled public function blocks a pass', () => {
  const source = 'plugin/src/panel/dom.ts'
  const result = { files: [], python: {} }
  assert.throws(() => covered(result, result, [], () => true, [source]), /missing coverage/i)
  result.files.push({ path: source, functions: [], branches: [], lines: [{ line: 1, count: 1 }] })
  const functions = [{ path: source, line: 1, name: 'missing' }]
  assert.throws(() => covered(result, result, functions, () => true, [source]), /missing.*unit/i)
})

test('unit evidence counts every Python function and rejects one never exercised by unit tests', () => {
  const path = 'omq/engine.py'
  const functions = { '': { summary: { covered_lines: 1 } }, 'Engine.step': { summary: { covered_lines: 0 } } }
  const run = { files: [], python: { [path]: { functions, executed_lines: [1], missing_lines: [],
    executed_branches: [], missing_branches: [] } } }
  assert.throws(() => covered(run, run, [], () => true, [path]), /missing unit coverage for Engine.step/)
  functions['Engine.step'].summary.covered_lines = 1
  assert.equal(covered(run, run, [], () => true, [path]).pythonFunctions, 1)
})

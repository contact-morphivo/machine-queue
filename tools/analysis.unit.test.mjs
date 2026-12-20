import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import ts from 'typescript'
import { analyze } from './analysis.mjs'

test('symbol resolution distinguishes unused, test-only and aliased production calls', ctx => {
  const temp = mkdtempSync(join(tmpdir(), 'omq-symbols-'))
  ctx.after(() => rmSync(temp, { recursive: true, force: true }))
  const names = ['core.ts', 'client.ts', 'core.unit.test.ts'].map(name => join(temp, name))
  writeFileSync(names[0], `export function dead(){return 42}
    export function onlyTest(){return true}
    export function alive(){return 0}
    const port = 9090
    const copy = 9090`)
  writeFileSync(names[1], `import {alive as start} from './core'; start()`)
  writeFileSync(names[2], `import {onlyTest} from './core'; onlyTest()`)
  const program = ts.createProgram(names, { noLib: true, types: [], module: ts.ModuleKind.CommonJS })
  const results = analyze(program, file => /\/core\.ts$|\/client\.ts$/.test(file))
  assert.equal(results.deadCode.length, 1)
  assert.match(results.deadCode[0], /dead/)
  assert.equal(results.testOnly.length, 1)
  assert.match(results.testOnly[0], /onlyTest/)
  assert.equal(results.magicNumbers.length, 1)
  assert.equal(results.duplicateConstants.length, 1)
})

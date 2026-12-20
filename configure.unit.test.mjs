import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configure, fromArgs } from './configure.mjs'

test('requires a supported, explicitly selected project source with real paths', context => {
  const root = mkdtempSync(join(tmpdir(), 'omq-config-'))
  context.after(() => rmSync(root, { force: true, recursive: true }))
  const file = join(root, 'input.json')
  const output = join(root, 'output')
  assert.throws(() => configure(), /Usage/)
  writeFileSync(file, '{}')
  assert.throws(() => configure(file, root, output), /Unknown/)
  const source = { source: 'machine-queue-http', hosts: 'ports.json' }
  writeFileSync(file, JSON.stringify(source))
  assert.throws(() => configure(file, root, output), /Missing/)
  assert.equal(existsSync(output), false)
  writeFileSync(join(root, 'ports.json'), '{}')
  assert.equal(configure(file, undefined, output), output)
  const data = JSON.parse(readFileSync(join(output, 'source.json')))
  assert.equal(data.hosts, join(root, 'ports.json'))
  assert.equal(data.service, undefined)
  assert.equal(data.command, undefined)
  const manifest = () => JSON.parse(readFileSync(join(output, 'orca-plugin.json'))).contributes
  assert.equal(manifest().mcpServers, undefined)
  writeFileSync(file, JSON.stringify({ ...source, mcp: true }))
  assert.throws(() => configure(file, root, output), /port/i)
  writeFileSync(join(root, 'ports.json'), JSON.stringify({ port: 9078 }))
  configure(file, root, output)
  assert.deepEqual(manifest().mcpServers, [{ name: 'machine_queue', url: 'http://127.0.0.1:9078/mcp' }])
  configure(file, root, output, true, false)
  assert.equal(manifest().mcpServers, undefined)
  writeFileSync(file, JSON.stringify({ ...source, mcp: 'http://not-allowed.test/' }))
  configure(file, root, output)
  assert.equal(manifest().mcpServers, undefined)
})

test('CLI resolves its descriptor and an optional base, with navigation only when allowed', () => {
  const calls = []
  const build = (...args) => { calls.push(args); return 'path containing spaces' }
  assert.equal(fromArgs(['--no-navigation', 'a', 'b'], build), 'orca plugin dev load "path containing spaces" --json')
  fromArgs(['a'], build)
  fromArgs(['--no-mcp', 'a', 'b'], build)
  assert.deepEqual(calls, [['a', 'b', undefined, false, true], ['a', undefined, undefined, true, true],
    ['a', 'b', undefined, true, false]])
})

test('a standalone source carries only credential and discovery paths, never the secret', t => {
  const root = mkdtempSync(join(tmpdir(), 'omq-bound-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const file = join(root, 'orca.json')
  const output = join(root, 'plugin')
  const cfg = { source: 'machine-queue-http', hosts: 'runtime.json', credential: 'panel.json' }
  writeFileSync(file, JSON.stringify(cfg))
  writeFileSync(join(root, 'runtime.json'), '{}')
  writeFileSync(join(root, 'panel.json'), JSON.stringify({ token: 'not-for-a-manifest' }))
  configure(file, undefined, output)
  const built = readFileSync(join(output,'source.json'), 'utf8')
  assert.equal(JSON.parse(built).credential, join(root,'panel.json'))
  assert.ok(!built.includes('not-for-a-manifest'))
  writeFileSync(file,JSON.stringify({...cfg, service:'legacy.py'}))
  assert.throws(() => configure(file, undefined, output), /independent/i)
})

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configure } from './configure.mjs'

test('the development copy contains only runtime files and can bind to a different stable checkout', context => {
  const root = mkdtempSync(join(tmpdir(), 'omq-copy-'))
  context.after(() => rmSync(root, { force: true, recursive: true }))
  const input = join(root, 'input.json')
  const stable = join(root, 'permanent project')
  const output = join(root, 'plugin')
  const source = { source: 'machine-queue-http', hosts: 'ports.json', service: 'serve.py', command: 'Queue: Show' }
  mkdirSync(stable)
  writeFileSync(input, JSON.stringify(source))
  writeFileSync(join(stable, source.hosts), '{}')
  writeFileSync(join(stable, source.service), 'raise RuntimeError("never execute at configuration time")')
  configure(input, stable, output)
  const disk = file => JSON.parse(readFileSync(join(output, file)))
  assert.equal(disk('source.json').service, join(stable, source.service))
  const manifest = disk('orca-plugin.json')
  assert.equal(manifest.engines.orca, '>=1.4.313')
  assert.equal(manifest.contributes.commands[0].title, source.command)
  assert.equal(manifest.contributes.settings.find(setting => setting.key === 'language').default, 'auto')
  assert.equal(manifest.contributes.settings.find(setting => setting.key === 'humanNotifications').default, true)
  for (const kind of ['notifications:show', 'storage:own']) assert.ok(manifest.capabilities.some(c => c.kind === kind))
  const contents = readdirSync(output, { recursive: true }).map(name => name.replaceAll('\\', '/'))
  assert.ok(contents.includes(manifest.main))
  assert.ok(contents.includes(manifest.contributes.panels[0].entry))
  assert.equal(contents.some(path => /CLAUDE|\.test\.|\.fixture\.|__pycache__/.test(path)), false)
  assert.deepEqual(JSON.parse(readFileSync(input)), source)
  configure(input, stable, output, false)
  assert.deepEqual(disk('orca-plugin.json').capabilities, [{ kind: 'settings:own' }])
  assert.ok(disk('orca-plugin.json').contributes.settings.every(s => s.key !== 'humanNotifications'))
  assert.equal(disk('orca-plugin.json').engines.orca, '>=1.4.312')
  configure(input, stable, output)
  assert.deepEqual(disk('orca-plugin.json'), manifest)
})

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configure, fromArgs, installDir } from './configure.mjs'

const root = dirname(fileURLToPath(import.meta.url))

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
  fromArgs(['a', '--output', 'private', 'b'], build)
  assert.throws(() => fromArgs(['a', '--output'], build), /needs a folder/)
  assert.deepEqual(calls, [['a', 'b', undefined, false, true], ['a', undefined, undefined, true, true],
    ['a', 'b', undefined, true, false], ['a', 'b', 'private', true, true]])
})

test('the generated plugin lives in a private folder outside the checkout on every system', t => {
  const home = join('/', 'home', 'someone')
  assert.equal(installDir('darwin', {}, home), join(home, 'Library', 'Application Support', 'orca-machine-queue', 'plugin'))
  assert.equal(installDir('win32', { LOCALAPPDATA: join('C:', 'Local') }, home), join('C:', 'Local', 'orca-machine-queue', 'plugin'))
  assert.equal(installDir('win32', {}, home), join(home, 'AppData', 'Local', 'orca-machine-queue', 'plugin'))
  assert.equal(installDir('linux', { XDG_DATA_HOME: join('/', 'data') }, home), join('/', 'data', 'orca-machine-queue', 'plugin'))
  assert.equal(installDir('linux', {}, home), join(home, '.local', 'share', 'orca-machine-queue', 'plugin'))
  assert.ok(!installDir().startsWith(root), 'never inside this repository')
  const temp = mkdtempSync(join(tmpdir(), 'omq-private-'))
  t.after(() => rmSync(temp, { force: true, recursive: true }))
  const file = join(temp, 'orca.json')
  writeFileSync(join(temp, 'ports.json'), '{}')
  writeFileSync(file, JSON.stringify({ source: 'machine-queue-http', hosts: 'ports.json' }))
  const output = join(temp, 'private', 'plugin')
  configure(file, undefined, output)
  writeFileSync(join(output, 'src', 'stale.ts'), 'export const stale = 1')
  configure(file, undefined, output)
  assert.equal(existsSync(join(output, 'src', 'stale.ts')), false, 'a removed source file does not survive')
  if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o777, 0o700)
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

test('a project with a local token registers its stdio MCP bridge and never a bare URL', t => {
  const root = mkdtempSync(join(tmpdir(), 'omq-token-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const file = join(root, 'orca.json')
  const output = join(root, 'plugin')
  writeFileSync(join(root, 'ports.json'), JSON.stringify({ port: 9078 }))
  writeFileSync(join(root, 'bridge.py'), '')
  writeFileSync(join(root, 'token'), 'x'.repeat(43))
  const source = { source: 'machine-queue-http', hosts: 'ports.json', mcp: true, localToken: 'token', mcpBridge: 'bridge.py' }
  writeFileSync(file, JSON.stringify(source))
  configure(file, undefined, output)
  const built = JSON.parse(readFileSync(join(output, 'source.json'), 'utf8'))
  assert.equal(built.localToken, join(root, 'token'))
  assert.equal(built.mcpBridge, join(root, 'bridge.py'))
  assert.ok(!readFileSync(join(output, 'source.json'), 'utf8').includes('x'.repeat(43)))
  const [server] = JSON.parse(readFileSync(join(output, 'orca-plugin.json'))).contributes.mcpServers
  assert.deepEqual(server, { name: 'machine_queue', command: process.platform === 'win32' ? 'python' : 'python3',
    args: ['-IB', join(root, 'bridge.py')] })
  writeFileSync(file, JSON.stringify({ ...source, localToken: '~/omq-token-that-does-not-exist' }))
  assert.throws(() => configure(file, undefined, output), new RegExp('Missing ' + join(homedir(), 'omq-token').replace(/\\/g, '\\\\')))
  writeFileSync(file, JSON.stringify({ ...source, credential: 'token' }))
  assert.throws(() => configure(file, undefined, output), /independent/)
})

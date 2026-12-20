import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { setLanguage } from '../messages.ts'
setLanguage('pl')
import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { writeFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { configuration, LocalService, settings } from './service.ts'
import { poll } from '../constants.ts'
import { port, project } from './provider.fixture.ts'

test('automatic ports come from provider data, environment and then per-host Orca settings', t => {
  const { config, file } = project(t)
  assert.deepEqual(configuration(file), config)
  assert.equal(settings(config).port, port)
  assert.equal(settings(config).peerPort, port)
  const env = { OMQ_FIXTURE_PORT: '5318' }
  assert.equal(settings(config, {}, env).port, 5318)
  const options = settings(config, { localPort: 1055, peerPort: 3355 }, env)
  assert.equal(options.port, 1055)
  assert.equal(options.peerPort, 3355)
  assert.equal(settings(config, { localPort: 1001, peerPort: 0 }).peerPort, port)
  assert.throws(() => settings(config, { localPort: 65536 }))
  assert.throws(() => settings(config, {}, { OMQ_FIXTURE_PORT: 'oops' }))
  writeFileSync(file, '{"source":"unknown"}')
  assert.throws(() => configuration(file), /Nieobsługiwane/)
  assert.throws(() => configuration(new URL('./missing', file)), /Brak źródła/)
  setLanguage('fr-FR')
  try {
    assert.throws(() => configuration(file), /Unsupported queue source/)
    assert.throws(() => configuration(new URL('./missing', file)), /Missing queue source/)
    assert.throws(() => settings(config, { localPort: -2 }), /Invalid queue port/)
  } finally { setLanguage('pl') }
})

test('service supervision owns just one child, reloads it on source or port changes and backs off on failure', t => {
  const { config, dir } = project(t)
  config.service = join(dir, 'fake.py')
  writeFileSync(config.service, '# test')
  let now = 0
  let closed = 0
  const children: EventEmitter[] = []
  const messages: string[] = []
  const launch = ((_: string, args: string[]) => {
    assert.ok(args.includes(config.service!))
    assert.ok(args.includes('127.0.0.1'))
    const child = Object.assign(new EventEmitter(), { stdin: { end() { closed++ } } })
    children.push(child)
    return child
  }) as unknown as typeof spawn
  const service = new LocalService(config, message => messages.push(message), launch, () => now)
  service.start(port)
  service.start(port)
  service.update(port)
  assert.equal(children.length, 1)
  assert.equal(closed, 0)
  utimesSync(config.service, 100, 100)
  service.update(port)
  assert.equal(closed, 1)
  service.start(port)
  children[0].emit('close')
  assert.equal(messages.length, 0)
  service.update(port + 1)
  assert.equal(closed, 2)
  service.start(port + 1)
  children[2].emit('error', Error('test'))
  children[2].emit('close')
  service.start(port + 1)
  assert.equal(children.length, 3)
  now += poll.serviceRetry
  service.start(port + 1)
  assert.equal(children.length, 4)
  assert.equal(messages.length, 2)
  service.close()
  assert.equal(closed, 3)
})

import { panelRequest } from './service.ts'
import { loopback } from '../constants.ts'
test('private panel credentials are bound to one exact local endpoint, ignoring old manual port overrides', async t => {
  const { config, dir } = project(t)
  const credential = join(dir,'panel.json')
  const secured = { ...config, credential }
  const runtime = { machine: 'machine', instance: 'generation', port, machines: {} }
  writeFileSync(config.hosts, JSON.stringify(runtime))
  writeFileSync(credential, JSON.stringify({ machine:'machine', token:'secret-token', role:'panel' }))
  assert.equal(settings(secured,{localPort:5333,peerPort:6000}).port, port)
  const path = `http://${loopback}:${port}/api/snapshot`
  let calls = 0
  const get = panelRequest(secured,port,async (url, opts) => {
    calls++
    assert.equal(String(url),path)
    const headers = new Headers(opts?.headers)
    assert.equal(headers.get('Authorization'), 'Bearer secret-token')
    assert.equal(headers.get('X-OMQ-Machine'), 'machine')
    assert.equal(headers.get('X-OMQ-Instance'), 'generation')
    assert.equal(opts?.redirect, 'error')
    return Response.json({ ok:true })
  })
  await get(path)
  await assert.rejects(get('http://elsewhere.test:8080/api/snapshot'))
  await assert.rejects(get(`http://${loopback}:${port}/v1/jobs`))
  assert.equal(calls,1)
  assert.throws(() => panelRequest(secured, port+1, fetch))
  for (const change of [{machine:'other'}, {role:'owner'}, {token:null}]) {
    writeFileSync(credential, JSON.stringify({ machine:'machine', token:'tok', role:'panel', ...change }))
    assert.throws(() => panelRequest(secured,port,fetch))
  }
  writeFileSync(credential, JSON.stringify({ machine:'machine', token:'tok', role:'panel' }))
  writeFileSync(config.hosts, JSON.stringify({ ...runtime, instance:'' }))
  assert.throws(() => panelRequest(secured,port,fetch))
  assert.equal(panelRequest(config,port,fetch),fetch)
})

test('a project service token goes only to its own loopback API and is re-read for rotation', async t => {
  const { config, dir } = project(t)
  const localToken = join(dir, 'local-token')
  const token = 'a'.repeat(43)
  writeFileSync(localToken, token + '\n')
  const secured = { ...config, localToken }
  const path = `http://${loopback}:${port}/api/snapshot`
  const seen: string[] = []
  const get = panelRequest(secured, port, async (url, opts) => {
    const headers = new Headers(opts?.headers)
    seen.push(String(url) + ' ' + headers.get('Authorization'))
    assert.equal(opts?.redirect, 'error')
    return Response.json({ ok: true })
  })
  await get(path)
  await get(`http://${loopback}:${port}/api/peer/mode`, { method: 'POST' })
  await assert.rejects(get('http://elsewhere.test:8080/api/snapshot'))
  await assert.rejects(get(`http://${loopback}:${port + 1}/api/snapshot`))
  await assert.rejects(get(`http://${loopback}:${port}/mcp`))
  writeFileSync(localToken, 'b'.repeat(43))
  await get(path)
  assert.deepEqual(seen, [path + ' Bearer ' + token, `http://${loopback}:${port}/api/peer/mode Bearer ` + token,
    path + ' Bearer ' + 'b'.repeat(43)])
  for (const bad of ['', 'short', 'x'.repeat(40) + ' y']) {
    writeFileSync(localToken, bad)
    await assert.rejects(get(path))
  }
  assert.equal(seen.length, 3)
  // No port setting or variable can point the token at another loopback listener.
  const fixed = settings(secured, { localPort: port + 7, peerPort: port + 8 }, { OMQ_FIXTURE_PORT: String(port + 9) })
  assert.equal(fixed.port, port)
  assert.equal(fixed.peerPort, port)
})

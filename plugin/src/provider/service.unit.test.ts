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

import { createHash, createHmac } from 'node:crypto'
import { panelRequest } from './service.ts'
import { loopback } from '../constants.ts'
const mac = (label: string) => (key: string, ...parts: string[]) =>
  createHmac('sha256', key).update([label, ...parts].join('\n')).digest('hex')
const proof = mac('machine-queue proof v1')
const daemonProof = mac('omq proof v1')

test('private panel credentials are proved to one exact local endpoint, ignoring old manual port overrides', async t => {
  const { config, dir } = project(t)
  const credential = join(dir,'panel.json')
  const secured = { ...config, credential }
  const runtime = { machine: 'machine', instance: 'generation', port, machines: {} }
  writeFileSync(config.hosts, JSON.stringify(runtime))
  writeFileSync(credential, JSON.stringify({ machine:'machine', token:'secret-token', role:'panel' }))
  assert.equal(settings(secured,{localPort:5333,peerPort:6000}).port, port)
  const verifier = createHash('sha256').update('secret-token').digest('hex')
  const path = `http://${loopback}:${port}/api/snapshot`
  const heard: string[] = []
  const issued = new Set<string>()
  // The daemon: a single-use challenge, a proof keyed by the panel's stored verifier, a proof back.
  const daemon = (back = true): typeof fetch => async (url, opts) => {
    const headers = new Headers(opts?.headers)
    heard.push(String(url) + ' ' + JSON.stringify([...headers]))
    assert.equal(opts?.redirect, 'error')
    const target = new URL(String(url))
    if (target.pathname === '/v1/challenge') {
      const challenge = String(issued.size + 1).padStart(22, 'c')
      issued.add(challenge)
      return Response.json({ challenge })
    }
    assert.equal(target.pathname, '/api/snapshot')
    assert.equal(headers.get('X-OMQ-Machine'), 'machine')
    assert.equal(headers.get('X-OMQ-Instance'), 'generation')
    const [, id, challenge, nonce, given] = /^OMQ-Proof id=(panel), challenge=(\S{22}), nonce=(\S{22}), proof=([0-9a-f]{64})$/
      .exec(headers.get('Authorization') ?? '') ?? []
    assert.ok(issued.delete(challenge), 'a challenge is used once')
    assert.equal(given, daemonProof(verifier, 'client', id, challenge, nonce, 'GET', target.pathname))
    return Response.json({ ok: true }, { headers: back ? { 'X-OMQ-Proof': daemonProof(verifier, 'server', id, challenge, nonce) } : {} })
  }
  const get = panelRequest(secured, port, daemon())
  assert.equal((await get(path)).status, 200)
  await assert.rejects(get('http://elsewhere.test:8080/api/snapshot'))
  await assert.rejects(get(`http://${loopback}:${port}/v1/jobs`))
  assert.equal(heard.length, 2)
  await assert.rejects(panelRequest(secured, port, daemon(false))(path), /did not prove|nie udowodniła/)
  assert.ok(heard.every(line => !line.includes('secret-token') && !line.includes(verifier) && !/Bearer/.test(line)))
  assert.throws(() => panelRequest(secured, port+1, fetch))
  for (const change of [{machine:'other'}, {role:'owner'}, {token:null}, {token:7}]) {
    writeFileSync(credential, JSON.stringify({ machine:'machine', token:'tok', role:'panel', ...change }))
    assert.throws(() => panelRequest(secured,port,fetch))
  }
  writeFileSync(credential, JSON.stringify({ machine:'machine', token:'tok', role:'panel' }))
  writeFileSync(config.hosts, JSON.stringify({ ...runtime, instance:'' }))
  assert.throws(() => panelRequest(secured,port,fetch))
  assert.equal(panelRequest(config,port,fetch),fetch)
})

test('a project service token is proved, never sent, and only a reply proving it back counts', async t => {
  const { config, dir } = project(t)
  const localToken = join(dir, 'local-token')
  const token = 'a'.repeat(43)
  writeFileSync(localToken, token + '\n')
  const secured = { ...config, localToken }
  const path = `http://${loopback}:${port}/api/snapshot`
  const heard: string[] = []
  let current = token
  let counter = 0
  // The provider: one single-use challenge per request, a proof check and a proof back.
  const issued = new Set<string>()
  const service: typeof fetch = async (url, opts) => {
    const headers = new Headers(opts?.headers)
    heard.push(String(url) + ' ' + JSON.stringify([...headers]))
    assert.equal(opts?.redirect, 'error')
    const target = new URL(String(url))
    if (target.pathname === '/api/challenge') {
      const challenge = String(++counter).padStart(22, 'c')
      issued.add(challenge)
      return Response.json({ challenge })
    }
    const [, challenge, nonce, given] = /^Queue-Proof challenge=(\S{22}), nonce=(\S{22}), proof=([0-9a-f]{64})$/
      .exec(headers.get('Authorization') ?? '') ?? []
    assert.ok(issued.delete(challenge), 'a challenge is used once')
    assert.equal(given, proof(current, 'client', challenge, nonce, (opts?.method ?? 'GET').toUpperCase(), target.pathname))
    return Response.json({ ok: true }, { headers: { 'X-Queue-Proof': proof(current, 'server', challenge, nonce) } })
  }
  const get = panelRequest(secured, port, service)
  assert.equal((await get(path)).status, 200)
  assert.equal((await get(`http://${loopback}:${port}/api/peer/mode`, { method: 'post' })).status, 200)
  await assert.rejects(get('http://elsewhere.test:8080/api/snapshot'))
  await assert.rejects(get(`http://${loopback}:${port + 1}/api/snapshot`))
  await assert.rejects(get(`http://${loopback}:${port}/mcp`))
  current = 'b'.repeat(43)
  writeFileSync(localToken, current)
  assert.equal((await get(path)).status, 200)
  for (const bad of ['', 'short', 'x'.repeat(40) + ' y']) {
    writeFileSync(localToken, bad)
    await assert.rejects(get(path))
  }
  assert.equal(heard.length, 6)
  // A listener that took the port while the service was down: it never hears the token and is not believed.
  writeFileSync(localToken, current)
  const impostor = (body: unknown, extra: Record<string, string> = {}) => panelRequest(secured, port, async (url, opts) => {
    heard.push(String(url) + ' ' + JSON.stringify([...new Headers(opts?.headers)]))
    return new URL(String(url)).pathname === '/api/challenge' ? Response.json(body) : Response.json({}, { headers: extra })
  })
  await assert.rejects(impostor({ challenge: 'i'.repeat(22) })(path), /did not prove|nie udowodniła/)
  await assert.rejects(impostor({ challenge: 'i'.repeat(22) }, { 'X-Queue-Proof': '0'.repeat(64) })(path), /did not prove|nie udowodniła/)
  await assert.rejects(impostor({ challenge: '../x' })(path), /did not prove|nie udowodniła/)
  await assert.rejects(impostor({ challenge: 'i'.repeat(9000) })(path))
  assert.ok(heard.every(line => !line.includes(token) && !line.includes(current) && !/Bearer/.test(line)))
  // No port setting or variable can point the token at another loopback listener.
  const fixed = settings(secured, { localPort: port + 7, peerPort: port + 8 }, { OMQ_FIXTURE_PORT: String(port + 9) })
  assert.equal(fixed.port, port)
  assert.equal(fixed.peerPort, port)
})

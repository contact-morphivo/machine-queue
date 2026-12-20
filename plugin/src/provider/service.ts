import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { limits, loopback, poll } from '../constants.ts'
import { t } from '../messages.ts'
import { boundedJson } from './http.ts'

export const python = process.platform === 'win32' ? 'python' : 'python3'

export type Config = {
  source: 'machine-queue-http'
  hosts: string
  credential?: string
  localToken?: string
  mcpBridge?: string
  monitorDispatches?: boolean
  service?: string
  admission?: string
  portVariable?: string
  hostVariables?: Record<string, string>
}
export type Settings = {
  port: number
  peerPort: number
  machines: Record<string, { host: string; fallback: string }>
}

export function configuration(file = new URL('../../source.json', import.meta.url)): Config {
  if (!existsSync(file)) throw new Error(t('missingSource'))
  const config = JSON.parse(readFileSync(file, 'utf8'))
  if (config.source !== 'machine-queue-http') throw new Error(t('unsupportedSource'))
  return config
}

export type Overrides = { localPort?: unknown; peerPort?: unknown }

export function settings(config: Config, overrides: Overrides = {}, env = process.env): Settings {
  const value = JSON.parse(readFileSync(config.hosts, 'utf8'))
  // A local token goes only to the port of the installed service: no setting or variable redirects it.
  if (config.credential || config.localToken) {
    overrides = {}
    env = {}
  }
  const automatic = (config.portVariable && env[config.portVariable]) || value.port
  const port = Number(overrides.localPort || automatic)
  const peerPort = Number(overrides.peerPort || automatic)
  if (![port, peerPort].every(n => Number.isInteger(n) && n > 0 && n <= limits.maxPort)) {
    throw new Error(t('invalidPort'))
  }
  return { port, peerPort, machines: value.machines }
}

// A project service that demands its owner-only token from every local client, as Orca does.
// The token itself never leaves its file. While the service is down another account may listen on
// its port, so each request answers a single-use challenge with an HMAC, and a reply counts only
// when it proves the token back. A listener without the token learns nothing it can reuse.
const tokenFormat = /^[A-Za-z0-9_-]{32,256}$/
const nonceFormat = /^[A-Za-z0-9_-]{22}$/

// One challenge-and-response exchange for both local services. A project service keys its proofs
// with the token in `localToken`; the machine daemon keys them with the stored verifier of the
// principal, SHA-256 of its token, and binds the principal ID as well. Neither key ever travels.
type Protocol = { label: string; challenge: string; header: string; scheme: string; id?: string }
const queueProtocol: Protocol = { label: 'machine-queue proof v1', challenge: '/api/challenge', header: 'X-Queue-Proof',
  scheme: 'Queue-Proof' }
const daemonProtocol: Protocol = { label: 'omq proof v1', challenge: '/v1/challenge', header: 'X-OMQ-Proof',
  scheme: 'OMQ-Proof' }

function mac(label: string, key: string, parts: string[]) {
  return createHmac('sha256', key).update([label, ...parts].join('\n')).digest('hex')
}

function same(actual: string, expected: string) {
  return actual.length === expected.length && timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

async function challenge(base: string, path: string, send: typeof fetch, signal?: AbortSignal | null) {
  const offer = await send(new URL(path, base), { redirect: 'error', ...(signal && { signal }) })
  const value = offer.ok ? (await boundedJson(offer, limits.challengeBytes) as { challenge?: unknown })?.challenge
    : await offer.body?.cancel()
  if (typeof value !== 'string' || !nonceFormat.test(value)) throw new Error(t('unprovenService'))
  return value
}

async function proved(protocol: Protocol, key: string, base: string, target: URL, send: typeof fetch,
  opts: RequestInit | undefined, extra: Record<string, string> = {}) {
  const offered = await challenge(base, protocol.challenge, send, opts?.signal)
  const nonce = randomBytes(limits.nonceBytes).toString('base64url')
  const method = (opts?.method ?? 'GET').toUpperCase()
  const path = target.pathname + target.search
  const bound = protocol.id === undefined ? [] : [protocol.id]
  const headers = new Headers(opts?.headers)
  headers.set('Authorization', `${protocol.scheme} ${bound.map(id => `id=${id}, `).join('')}challenge=${offered}, ` +
    `nonce=${nonce}, proof=${mac(protocol.label, key, ['client', ...bound, offered, nonce, method, path])}`)
  for (const [name, value] of Object.entries(extra)) headers.set(name, value)
  const response = await send(target, { ...opts, headers, redirect: 'error' })
  if (!same(response.headers.get(protocol.header) ?? '', mac(protocol.label, key, ['server', ...bound, offered, nonce]))) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(t('unprovenService'))
  }
  return response
}

function localTokenRequest(file: string, port: number, send: typeof fetch): typeof fetch {
  const base = `http://${loopback}:${port}`
  return async (url, opts) => {
    const target = new URL(String(url))
    if (target.origin !== base || !target.pathname.startsWith('/api/')) throw new Error(t('unsupportedSource'))
    // Read on each call: a rotated token takes effect without reloading the plugin.
    const token = readFileSync(file, 'utf8').trim()
    if (!tokenFormat.test(token)) throw new Error(t('unsupportedSource'))
    return proved(queueProtocol, token, base, target, send, opts)
  }
}

export function panelRequest(config: Config, port: number, send: typeof fetch): typeof fetch {
  if (!config.credential) return config.localToken ? localTokenRequest(config.localToken, port, send) : send
  const runtime = JSON.parse(readFileSync(config.hosts, 'utf8'))
  const claim = JSON.parse(readFileSync(config.credential, 'utf8'))
  if (runtime.port !== port || !runtime.machine || claim.machine !== runtime.machine ||
      !runtime.instance || claim.role !== 'panel' || typeof claim.token !== 'string' || !claim.token) {
    throw new Error(t('unsupportedSource'))
  }
  const base = `http://${loopback}:${port}`
  // The daemon stores only the verifier and proves it back. The panel principal's ID is its role.
  const verifier = createHash('sha256').update(claim.token).digest('hex')
  const protocol = { ...daemonProtocol, id: claim.role }
  return async (url, opts) => {
    const target = new URL(String(url))
    if (target.origin !== base || !target.pathname.startsWith('/api/')) throw new Error(t('unsupportedSource'))
    return proved(protocol, verifier, base, target, send, opts,
      { 'X-OMQ-Machine': runtime.machine, 'X-OMQ-Instance': runtime.instance })
  }
}

export function bash() {
  if (process.platform !== 'win32') return '/bin/bash'
  const candidates = [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
  return candidates.filter(Boolean).map(base => join(base!, 'Git', 'bin', 'bash.exe')).find(path => existsSync(path))
}

export class LocalService {
  private child?: ChildProcess
  private version = ''
  private port?: number
  private nextStart = 0

  private config: Config
  private log: (message: string) => void
  private launch: typeof spawn
  private now: () => number

  constructor(config: Config, log: (message: string) => void, launch = spawn, now = Date.now) {
    this.config = config
    this.log = log
    this.launch = launch
    this.now = now
  }

  private fingerprint() {
    const dir = dirname(this.config.service!)
    const files = readdirSync(dir).filter(name => name.endsWith('.py')).map(name => join(dir, name))
    return [...files, this.config.hosts].map(file => statSync(file).mtimeMs).join('/')
  }

  update(port: number) {
    // An external service is never stopped or replaced. Reload our own Python modules on update.
    if (this.child && (port !== this.port || this.version !== this.fingerprint())) {
      this.close()
      this.nextStart = 0
    }
  }

  // Called only for a refused loopback connection, never for a busy server or an HTTP error.
  start(port: number) {
    if (this.child || !this.config.service || this.now() < this.nextStart) return
    this.nextStart = this.now() + poll.serviceRetry
    const shell = bash()
    if (!shell) return this.log('Git Bash is required to start the local queue service.')
    this.version = this.fingerprint()
    this.port = port
    const runner = fileURLToPath(new URL('./service.py', import.meta.url))

    const child = this.launch(python, ['-IB', runner, this.config.service, shell, '--host', loopback,
      '--port', String(port)], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
    this.child = child
    child.once('error', () => this.log('Cannot start the local queue service. Check Python and Bash.'))
    child.once('close', () => {
      if (this.child === child) {
        this.child = undefined
        this.log('The local queue service stopped. Retrying after a short delay.')
      }
    })
  }

  close() {
    this.child?.stdin?.end()
    this.child = undefined
  }
}

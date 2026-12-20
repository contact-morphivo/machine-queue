import { createHash, createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { TestContext } from 'node:test'
import { machineName } from '../orca.ts'
import type { Config } from './service.ts'

export const port = 4812
export const here = machineName(process.platform, 'Lokalna')
export const there = process.platform === 'win32' ? 'Mac' : 'Windows'

export function project(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'omq-fixture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = pathToFileURL(join(dir, 'source.json'))
  const config: Config = { source: 'machine-queue-http', hosts: join(dir, 'hosts.json'),
    portVariable: 'OMQ_FIXTURE_PORT', hostVariables: { [there]: 'OMQ_FIXTURE_PEER' } }
  writeFileSync(config.hosts, JSON.stringify({
    port, machines: {
      [there]: { host: 'peer.test', fallback: '192.0.2.1' },
      [here]: { host: 'local.test', fallback: '192.0.2.2' }
    }
  }))
  writeFileSync(file, JSON.stringify(config))
  return { dir, file, config }
}

/** A daemon double that issues challenges and proves the panel credential back, like `omq serve`. */
export function provingDaemon(token: string, handler: typeof fetch): typeof fetch {
  const verifier = createHash('sha256').update(token).digest('hex')
  const mac = (...parts: string[]) => createHmac('sha256', verifier).update(['omq proof v1', ...parts].join('\n')).digest('hex')
  return async (target, opts) => {
    if (new URL(String(target)).pathname === '/v1/challenge') return Response.json({ challenge: 'c'.repeat(22) })
    const [, id, challenge, nonce] = /^OMQ-Proof id=(\S+), challenge=(\S{22}), nonce=(\S{22}), /
      .exec(new Headers(opts?.headers).get('Authorization') ?? '') ?? []
    const response = await handler(target, opts)
    const headers = new Headers(response.headers)
    headers.set('X-OMQ-Proof', mac('server', id, challenge, nonce))
    return new Response(response.body, { status: response.status, headers })
  }
}

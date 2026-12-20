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

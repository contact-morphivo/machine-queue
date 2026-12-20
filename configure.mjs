// Bind one trusted project to a private development copy. Never run code discovered in a workspace.
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loopback } from './plugin/src/constants.ts'
import { settings } from './plugin/src/provider/service.ts'

const root = dirname(fileURLToPath(import.meta.url))

/** @param {Record<string, unknown>} source */
function validateSource(source) {
  if (source.source !== 'machine-queue-http') throw new Error('Unknown queue source')
  if (source.credential && (source.service || source.admission || source.mcp)) {
    throw new Error('An independent machine queue manages its own service, policy and authenticated agent endpoint')
  }
}

/** @param {string} input @param {string | undefined} [base] @param {string} [output]
 * @param {boolean} [navigate] @param {boolean} [agents] */
export function configure(input, base, output = join(root, '.local'), navigate = true, agents = true) {
  if (!input) throw new Error('Usage: node configure.mjs <source.json> [stable source directory]')
  const source = JSON.parse(readFileSync(input, 'utf8'))
  validateSource(source)
  for (const name of ['hosts', 'service', 'admission', 'credential']) {
    if (name !== 'hosts' && !source[name]) continue
    source[name] = resolve(base || dirname(input), source[name])
    if (!existsSync(source[name])) throw new Error(`Missing ${source[name]}`)
  }
  const plugin = join(root, 'plugin')
  const manifest = JSON.parse(readFileSync(join(plugin, 'orca-plugin.json'), 'utf8'))
  if (source.command) manifest.contributes.commands[0].title = source.command
  if (agents && source.mcp === true) {
    const url = `http://${loopback}:${settings(source).port}/mcp`
    manifest.contributes.mcpServers = [{ name: 'machine_queue', url }]
  }
  if (!navigate) {
    // The paired worker uses the same plugin API on 1.4.312 without any workspace grants.
    manifest.engines.orca = '>=1.4.312'
    manifest.capabilities = [{ kind: 'settings:own' }]
    /** @type {{key: string}[]} */
    const controls = manifest.contributes.settings
    manifest.contributes.settings = controls.filter(item => item.key !== 'humanNotifications')
  }
  cpSync(join(plugin, 'src'), join(output, 'src'), {
    recursive: true,
    filter: path => !/(\.(test|fixture)\.\w+|CLAUDE\.md|__pycache__)$/.test(path)
  })
  for (const [file, value] of [['source.json', source], ['orca-plugin.json', manifest]]) {
    writeFileSync(join(output, file), JSON.stringify(value, null, 2) + '\n')
  }
  return output
}

/** @param {string[]} args @param {typeof configure} [build] */
export function fromArgs(args, build = configure) {
  const [input, base] = args.filter(arg => arg !== '--no-navigation' && arg !== '--no-mcp')
  const output = build(input, base, undefined, !args.includes('--no-navigation'), !args.includes('--no-mcp'))
  return `orca plugin dev load "${output}" --json`
}

if (import.meta.main) console.log(fromArgs(process.argv.slice(2)))

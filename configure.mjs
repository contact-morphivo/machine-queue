// Bind one trusted project to a private development copy. Never run code discovered in a workspace.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loopback } from './plugin/src/constants.ts'
import { python, settings } from './plugin/src/provider/service.ts'

const root = dirname(fileURLToPath(import.meta.url))
/** Owner-only: read, write and enter for this account alone. */
const privateMode = 0o700

/** @param {Record<string, unknown>} source */
function validateSource(source) {
  if (source.source !== 'machine-queue-http') throw new Error('Unknown queue source')
  if (source.credential && (source.service || source.admission || source.mcp || source.localToken || source.mcpBridge)) {
    throw new Error('An independent machine queue manages its own service, policy and authenticated agent endpoint')
  }
}

/**
 * The private folder Orca loads, outside every checkout and workspace. Orca runs edits in a
 * development folder without asking again, so agents working in this repository must never reach it.
 * @param {string} [platform] @param {Record<string, string | undefined>} [env] @param {string} [home]
 */
export function installDir(platform = process.platform, env = process.env, home = homedir()) {
  const data = platform === 'darwin' ? join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.LOCALAPPDATA || join(home, 'AppData', 'Local')
      : env.XDG_DATA_HOME || join(home, '.local', 'share')
  return join(data, 'orca-machine-queue', 'plugin')
}

/** @param {string} input @param {string | undefined} [base] @param {string} [output]
 * @param {boolean} [navigate] @param {boolean} [agents] */
export function configure(input, base, output = installDir(), navigate = true, agents = true) {
  if (!input) throw new Error('Usage: node configure.mjs <source.json> [stable source directory]')
  const source = JSON.parse(readFileSync(input, 'utf8'))
  validateSource(source)
  for (const name of ['hosts', 'service', 'admission', 'credential', 'localToken', 'mcpBridge']) {
    if (name !== 'hosts' && !source[name]) continue
    // The token lives in the owner's queue folder, outside the installed copy.
    const home = name === 'localToken' && /^~[\\/]/.test(source[name])
    source[name] = home ? join(homedir(), source[name].slice(2)) : resolve(base || dirname(input), source[name])
    if (!existsSync(source[name])) throw new Error(`Missing ${source[name]}`)
  }
  const plugin = join(root, 'plugin')
  const manifest = JSON.parse(readFileSync(join(plugin, 'orca-plugin.json'), 'utf8'))
  if (source.command) manifest.contributes.commands[0].title = source.command
  if (agents && source.mcp === true) {
    // An MCP URL carries no headers. A service that wants its token gets a local stdio bridge instead.
    const url = `http://${loopback}:${settings(source).port}/mcp`
    manifest.contributes.mcpServers = [source.mcpBridge
      ? { name: 'machine_queue', command: python, args: ['-IB', source.mcpBridge] }
      : { name: 'machine_queue', url }]
  }
  if (!navigate) {
    // The paired worker uses the same plugin API on 1.4.312 without any workspace grants.
    manifest.engines.orca = '>=1.4.312'
    manifest.capabilities = [{ kind: 'settings:own' }]
    /** @type {{key: string}[]} */
    const controls = manifest.contributes.settings
    manifest.contributes.settings = controls.filter(item => item.key !== 'humanNotifications')
  }
  mkdirSync(output, { recursive: true, mode: privateMode })
  // Windows ignores all but the write permission.
  chmodSync(output, privateMode)
  // A file removed from the source must not keep running from an earlier copy.
  rmSync(join(output, 'src'), { recursive: true, force: true })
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
  const at = args.indexOf('--output')
  const chosen = at < 0 ? undefined : args[at + 1]
  if (at >= 0 && !chosen) throw new Error('--output needs a folder')
  const rest = at < 0 ? args : [...args.slice(0, at), ...args.slice(at + 2)]
  const [input, base] = rest.filter(arg => arg !== '--no-navigation' && arg !== '--no-mcp')
  const output = build(input, base, chosen, !args.includes('--no-navigation'), !args.includes('--no-mcp'))
  return `orca plugin dev load "${output}" --json`
}

if (import.meta.main) console.log(fromArgs(process.argv.slice(2)))

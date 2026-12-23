import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

export const root = process.env.OMQ_ROOT ?? process.cwd()
export const output = process.env.OMQ_REPORT ?? join(root, '.quality')
export const node = process.execPath
export const python = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
export const orca = process.env.ORCA_CLI_COMMAND || (process.platform === 'linux' ? 'orca-ide' : 'orca')
export const text = path => readFileSync(path, 'utf8')
export const json = path => JSON.parse(text(path))
export const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
export const normalize = path => relative(process.cwd(), resolve(path)).replaceAll('\\', '/')
export const paths = base => readdirSync(base, { recursive: true, withFileTypes: true })
  .filter(row => row.isFile()).map(row => normalize(join(row.parentPath, row.name))).sort()
export const production = file =>
  (file === 'configure.mjs' || file.startsWith('plugin/src/') || file.startsWith('omq/')) && /\.(ts|mjs|py)$/.test(file) &&
  !/\.(test|fixture)\./.test(file)
export const sources = () => ['configure.mjs', ...paths('plugin/src').filter(production), ...paths('omq').filter(production)]
export const component = file => {
  if (file.startsWith('tests/demo/')) return 'demo'
  if (/^(omq|tests)\//.test(file)) {
    const name = file.split('/').at(-1).split('.')[0]
    if (['store', 'history'].includes(name)) return 'sqlite'
    if (['admission', 'blocks', 'forecast', 'policy', 'hooks'].includes(name)) return 'admission'
    if (['httpd', 'api', 'mcp'].includes(name)) return 'api'
    if (['runner', 'processes', 'device', 'containment'].includes(name)) return 'supervisor'
    if (['cli', 'client', 'attach', '__main__'].includes(name)) return 'cli'
    return 'daemon'
  }
  if (file.startsWith('tools/')) return 'tools'
  if (file.startsWith('configure.')) return 'setup'
  if (file.startsWith('plugin/src/panel/')) return 'panel'
  if (file.startsWith('plugin/src/provider/')) return 'provider'
  return 'runtime'
}

/** Every process a test command starts inherits this run's marker, so tools/reaper.py can find it. */
export const marker = { name: 'MACHINE_QUEUE_TEST_RUN', value: '' }

export function execute(program, args, { cwd, allowed = [0], timeout = 60_000, input } = {}) {
  const result = spawnSync(program, args, {
    cwd, encoding: 'utf8', windowsHide: true, input, timeout, maxBuffer: 64 * 1024 ** 2,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', NO_COLOR: '1', ...(marker.value && { [marker.name]: marker.value }) }
  })
  if (result.error) throw result.error
  if (!allowed.includes(result.status)) {
    const details = [result.stderr, result.stdout].filter(Boolean).join('\n')
    throw Error(`${program} ${args.slice(0, 3).join(' ')} failed (${result.status})\n${details.slice(0, 3000)}`)
  }
  return result
}

export function git(args, allowed) {
  return execute('git', args, { cwd: root, allowed }).stdout.trimEnd()
}

export function prerequisites() {
  if (process.versions.node.split('.')[0] !== '26') throw Error('Use Node 26 for these coverage baselines')
  for (const required of [python, 'plugin/.orca/types/tsconfig.json', 'node_modules/typescript/package.json']) {
    if (!existsSync(required)) throw Error('Missing ' + required + '. Run bash tools/setup.sh')
  }
}

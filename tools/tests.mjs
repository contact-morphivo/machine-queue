import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { component, execute, json, marker, node, output, paths, prerequisites, python, save } from './shared.mjs'

const fast = ['unit', 'component']
const tiers = { fast, all: [...fast, 'integration'], unit: ['unit'], component: ['component'], integration: ['integration'] }

function selected(level, tag) {
  if (!Object.hasOwn(tiers, level)) throw Error('Choose unit, component, integration, fast or all')
  const files = [...paths('plugin/src'), ...paths('tools'), ...paths('tests'), ...readdirSync('.')]
  return files.filter(file => (!tag || component(file) === tag) &&
    tiers[level].some(name => file.includes('.' + name + '.test.')) && /\.(ts|mjs|py)$/.test(file))
}

function pythonTests(files, cover) {
  if (!files.length) return { counts: {} }
  const data = join(output, 'python-coverage')
  const args = ['-m', 'coverage', 'run', '--branch', '--include=*/plugin/src/*.py,*/plugin/src/**/*.py,*/omq/*.py',
    '--data-file=' + data]
  const counts = JSON.parse(execute(python, [...(cover ? args : []), 'tools/python_suite.py', ...files],
    { timeout: 120_000 }).stdout)
  if (!cover) return { counts }
  const report = join(output, 'python.json')
  execute(python, ['-m', 'coverage', 'json', '--data-file=' + data, '-o', report])
  return { counts, files: json(report).files }
}

/** Run `body` with a fresh marker. A detached reaper ends the marked processes if this runner dies,
 * and a normal end fails when any of them outlived the suite. */
function reaped(body) {
  marker.value = randomUUID()
  const lifeline = spawn(python, ['tools/reaper.py', marker.value], { detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
  lifeline.unref()
  const reap = () => {
    const value = marker.value
    marker.value = ''
    const { survivors } = JSON.parse(execute(python, ['tools/reaper.py', value, '--now']).stdout)
    lifeline.stdin.end()
    return survivors
  }
  let result
  try {
    result = body()
  } catch (error) {
    reap()
    throw error
  }
  const survivors = reap()
  if (survivors.length) throw Error('Test processes outlived their suite: ' + survivors.join('; '))
  return result
}

export function suite(level, tag, cover = false) {
  return reaped(() => run(level, tag, cover))
}

function run(level, tag, cover) {
  const started = performance.now()
  const files = selected(level, tag)
  if (!files.length) throw Error('No matching tests for ' + level + ' ' + (tag ?? ''))
  const js = files.filter(path => !path.endsWith('.py'))
  const instrumentation = cover ? ['--experimental-test-coverage',
    '--test-coverage-include=plugin/src/**/*.ts', '--test-coverage-include=configure.mjs',
    '--test-coverage-exclude=**/*.test.ts', '--test-coverage-exclude=**/*.fixture.ts'] : []
  const args = ['--test', '--test-timeout=15000', '--test-reporter=./tools/coverage.mjs', ...instrumentation, ...js]
  const result = js.length ? JSON.parse(execute(node, args).stdout) : { counts: {}, files: [] }
  const py = pythonTests(files.filter(path => path.endsWith('.py')), cover)
  for (const [tier, n] of Object.entries(py.counts)) result.counts[tier] = (result.counts[tier] ?? 0) + n
  result.python = py.files
  result.ms = Math.round(performance.now() - started)
  save(join(output, level + '.json'), result)
  console.log(`${level}${tag ? ' / ' + tag : ''}: ${JSON.stringify(result.counts)} (${result.ms} ms)`)
  return result
}

if (import.meta.main) {
  prerequisites()
  mkdirSync(output, { recursive: true })
  suite(process.argv[2] ?? 'fast', process.argv[3])
}

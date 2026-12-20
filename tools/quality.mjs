import { appendFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { audit, changes, problems, tighten } from './ratchet.mjs'
import { metrics, covered } from './metrics.mjs'
import { suite } from './tests.mjs'
import { execute, git, json, node, orca, output, paths, save, text } from './shared.mjs'

const mode = process.argv[2]
const thresholdPath = 'quality-thresholds.json'
const limits = json(thresholdPath)
const history = 'docs/quality-history.csv'

function baseline() {
  const head = git(['rev-parse', '--verify', '--quiet', 'HEAD'], [0, 1])
  if (!head || mode === 'gate') return head
  const main = git(['rev-parse', '--verify', '--quiet', 'origin/main'], [0, 1])
  if (!main) throw Error('Fetch origin/main before checking the branch')
  return git(['merge-base', 'HEAD', main])
}

function changed(base) {
  if (!base) return () => true
  const staged = mode === 'gate'
  const diff = git(['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-renames', '--unified=0',
    ...(staged ? ['--cached'] : []), base, '--', 'plugin/src', 'configure.mjs', 'omq'])
  const extra = staged ? [] : git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0')
  return changes(diff, extra)
}

function exceptions(base) {
  if (!base) return []
  const old = JSON.parse(git(['show', base + ':' + thresholdPath]))
  const errors = audit(old, limits)
  if (!errors.length) return []
  const guide = 'docs/QUALITY.md'
  const previous = git(['show', base + ':' + guide])
  const entries = text(guide).split('\n').filter(line => !previous.includes(line) &&
    /^\| \d{4}-\d\d-\d\d \| owner .+ \| .+ \| .+ \|$/.test(line))
  return errors.filter(message => !entries.some(line => line.includes(' | ' + message + ' | ')))
    .map(message => 'Owner approval required for ' + message)
}

function plugin(command) {
  const options = { allowed: [0, 1, 2, 3], timeout: 120_000 }
  const { stdout, stderr, status } = execute(orca, ['plugin', command, 'plugin', '--json'], options)
  const reply = JSON.parse(stdout)
  save(join(output, 'orca-' + command + '.json'), reply)
  if (!reply.ok || status || reply.result.valid === false || reply.result.code) {
    throw Error(`orca plugin ${command} failed (${reply.error?.code || status})\n${stdout}\n${stderr}`)
  }
  console.log(`orca plugin ${command} passed`)
}

function record(result) {
  const hash = createHash('sha256')
  const files = ['configure.mjs', 'plugin/orca-plugin.json', ...paths('plugin/src'), 'pyproject.toml',
    ...paths('omq'), ...paths('tests')].filter(file => !file.includes('__pycache__/'))
  for (const file of files) hash.update(file).update('\0').update(text(file)).update('\0')
  const row = { utc: new Date().toISOString(), tree: hash.digest('hex').slice(0, 16), ...result.max,
    ...result.tests, fastMilliseconds: result.fastMilliseconds, changedLines: result.changedLines }
  for (const [component, coverage] of Object.entries(result.coverage)) {
    for (const [kind, value] of Object.entries(coverage)) row[component + '.' + kind] = value
  }
  const header = Object.keys(row).join(',')
  if (!existsSync(history)) appendFileSync(history, header + '\n')
  if (text(history).split('\n')[0] !== header) throw Error('Update the history schema explicitly')
  appendFileSync(history, Object.values(row).join(',') + '\n')
}

function run() {
  const started = performance.now()
  const base = baseline()
  const { max, publicFunctions, diagnostics } = metrics()
  for (const [metric, entries] of Object.entries(diagnostics)) {
    if (entries.length) console.error(metric, ...entries.slice(0, 8))
  }
  const units = suite('unit', undefined, true)
  const fast = suite('fast', undefined, true)
  const coverage = covered(units, fast, publicFunctions, changed(base))
  const result = { max, ...coverage, publicFunctions: publicFunctions.length,
    tests: fast.counts, fastMilliseconds: fast.ms }
  console.table(result.coverage)
  console.log(`Changed: ${result.changedLines}% (${result.locations} measured lines). Unit-tested functions: ` +
    `${result.publicFunctions} public JS/TS, ${result.pythonFunctions} Python.`)
  console.log(JSON.stringify(max))
  const errors = [...exceptions(base), ...problems(limits, result)]
  if (errors.length) {
    console.error('Uncovered changes:', result.missed)
    throw Error(errors.join('\n'))
  }
  if (mode !== 'gate') {
    // Orca's check command only renders components panels. Build our TypeScript separately.
    execute(node, ['node_modules/typescript/bin/tsc', '--project', 'plugin', '--outDir', join(output, 'build'),
      '--noEmit', 'false', '--noEmitOnError', '--rewriteRelativeImportExtensions'])
    console.log('TypeScript build passed')
    plugin('validate')
    plugin('check')
  }
  // Integration runs before every merge too: a broken panel relay once stayed hidden behind the fast tier.
  if (mode !== 'gate') result.tests.integration = suite('integration').counts.integration
  if (mode === 'check' || mode === 'tighten') plugin('test')
  if (mode === 'tighten') save(thresholdPath, tighten(limits, result))
  if (process.argv[3] === '--record') record(result)
  result.elapsedMilliseconds = Math.round(performance.now() - started)
  save(join(output, mode + '-result.json'), result)
  console.log(`${mode} passed in ${result.elapsedMilliseconds} ms`)
}

try { run() } catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

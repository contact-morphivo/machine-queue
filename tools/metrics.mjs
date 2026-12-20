import { existsSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { inspectTypes } from './analysis.mjs'
import { component, execute, json, node, normalize, output, paths, python, save, sources, text } from './shared.mjs'
import { totals } from './ratchet.mjs'

const testPath = file => file.replace(/^omq\//, 'tests/').replace(/(\.[^.]+)$/, '.unit.test$1')

function nodeLines(path, file) {
  const code = path.endsWith('.ts') ? stripTypeScriptTypes(text(path)) : text(path)
  const lines = code.split('\n').map(line => line.trim())
  // V8 also counts the whitespace left behind when Node erases TypeScript declarations.
  const executable = ({ line }) => lines[line - 1] && !/^(?:\/\/|\/\*|\*|import |[{}()[\],\s]+$)/.test(lines[line - 1])
  return {
    lines: file.lines.filter(executable).map(row => [row.line, row.count > 0]),
    branches: file.branches.map(row => row.count > 0)
  }
}

function pythonLines(path, units, file) {
  const functions = Object.keys(units.functions).filter(Boolean)
  for (const name of functions) {
    if (!units.functions[name].summary.covered_lines) throw Error(path + ' missing unit coverage for ' + name)
  }
  return {
    pythonFunctions: functions.length,
    lines: [...file.executed_lines.map(n => [n, true]), ...file.missing_lines.map(n => [n, false])],
    branches: [...file.executed_branches.map(() => true), ...file.missing_branches.map(() => false)]
  }
}

function byPath(run, path) {
  return run.files.find(file => normalize(file.path) === path) ??
    Object.entries(run.python ?? {}).find(([file]) => normalize(file) === path)?.[1]
}

export function covered(units, fast, publicFunctions, changed, pathsToCheck = sources()) {
  const files = pathsToCheck.map(path => {
    if (!existsSync(testPath(path))) throw Error('Missing unit test file for ' + path)
    const unit = byPath(units, path)
    const file = byPath(fast, path)
    if (!unit || !file) throw Error('Missing coverage for ' + path)
    for (const fn of publicFunctions.filter(fn => fn.path === path)) {
      if (!unit.functions.some(entry => entry.line === fn.line && entry.name === fn.name && entry.count)) {
        throw Error(`${path}:${fn.line} ${fn.name} missing unit coverage`)
      }
    }
    const result = path.endsWith('.py') ? pythonLines(path, unit, file) : nodeLines(path, file)
    return { path, component: component(path), ...result }
  })
  const pythonFunctions = files.reduce((total, file) => total + (file.pythonFunctions ?? 0), 0)
  return { ...totals(files, changed), pythonFunctions }
}

export function pythonMetrics(files, tests) {
  const input = JSON.stringify({ files, tests })
  return JSON.parse(execute(python, ['tools/python_metrics.py'], { input }).stdout)
}

function staticAnalysis(files) {
  const report = inspectTypes()
  const py = pythonMetrics(files.filter(path => path.endsWith('.py')),
    [...paths('plugin/src'), ...paths('tests')].filter(path => path.endsWith('.test.py')))
  for (const [name, entries] of Object.entries(py)) report[name].push(...entries)
  const warnings = { allowed: [0, 1] }
  const jsLint = execute(node, ['node_modules/oxlint/bin/oxlint', '--format=json', 'plugin/src', 'configure.mjs',
    'tools', 'tests'], warnings)
  const pyLint = execute(python, ['-m', 'ruff', 'check', '--output-format=json', 'plugin/src', 'tools', 'omq', 'tests'], warnings)
  report.lint = [...JSON.parse(jsLint.stdout).diagnostics, ...JSON.parse(pyLint.stdout)]
  save(join(output, 'diagnostics.json'), report)
  return report
}

export function metrics() {
  const files = sources()
  const { publicFunctions, ...diagnostics } = staticAnalysis(files)
  const max = Object.fromEntries(Object.entries(diagnostics).map(([name, list]) => [name, list.length]))
  const args = ['-m', 'lizard', '-l', 'typescript', '-l', 'javascript', '-l', 'python', '--csv', ...files]
  const functions = execute(python, args).stdout.trim().split('\n')
  const complexity = row => Number(row.split(',')[1])
  functions.sort((a, b) => complexity(b) - complexity(a))
  save(join(output, 'complexity.json'), functions)
  max.complexity = Math.max(...functions.map(complexity))
  const dir = join(output, 'jscpd')
  execute(node, ['node_modules/jscpd/bin/jscpd', '--silent', '--min-tokens', '50', '--format', 'typescript,python,javascript',
    '--reporters', 'json', '--output', dir, '--ignore', '**/*.test.*,**/*.fixture.*,**/CLAUDE.md', 'plugin/src', 'configure.mjs', 'omq'])
  const { clones, duplicatedLines } = json(join(dir, 'jscpd-report.json')).statistics.total
  return { max: { ...max, clones, copiedLines: duplicatedLines }, publicFunctions, diagnostics }
}

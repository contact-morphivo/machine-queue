// Execute the gate against the index without disturbing the developer's worktree.
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { join, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { git, node, output, prerequisites, root } from './shared.mjs'

const args = process.argv.slice(2)
if (args.length > 1 && args.join(' ') !== 'check --record') throw Error('Only check accepts --record')
prerequisites()
mkdirSync(output, { recursive: true })
const staged = args[0] === 'gate'
const tree = staged ? mkdtempSync(join(output, 'index-')) : root

try {
  if (staged) {
    if (!git(['diff', '--cached', '--name-only', '--no-renames'])) {
      console.log('The index has no changes.')
      process.exitCode = 0
    } else {
      git(['checkout-index', '--all', '--prefix=' + (tree + sep).replaceAll('\\', '/')])
      symlinkSync(join(root, 'node_modules'), join(tree, 'node_modules'), 'junction')
      cpSync('plugin/.orca/types', join(tree, 'plugin/.orca/types'), { recursive: true })
      run()
    }
  } else run()
} finally {
  if (staged) rmSync(tree, { recursive: true, force: true })
}

function run() {
  const result = spawnSync(node, ['--disable-warning=ExperimentalWarning', 'tools/quality.mjs', ...args], {
    cwd: tree, stdio: 'inherit',
    env: { ...process.env, OMQ_ROOT: root, OMQ_REPORT: output }
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
}

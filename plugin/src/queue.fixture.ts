import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'
import type { Job, Machine, Snapshot } from './protocol.ts'
import type { Cli } from './orca.ts'

export const signal = new AbortController().signal
export const change = { ticket: 14, pid: 1712, since: 500, priority: 8, previous: -3 }
export const job: Job = {
  ticket: change.ticket, pid: change.pid, since: change.since, priority: change.previous, alive: true,
  label: 'Batch 14', class: 'ctest', cores: 4, mem_gb: 6, gpu_slots: 1, exclusive: false,
  worktree: 'sand', branch: 'fix/one', waits_for: [13], why: 'older #13 timing waits'
}

export function sample(): Snapshot {
  return {
    status: { sampled_at: 1500, paused: false, pause_reason: '', rules: 10, free_ram_gb: 24 },
    jobs: {
      running: [{ ...job, ticket: 13, class: 'timing', label: 'Run 13', pid: 441, waits_for: [], why: '' }],
      waiting: [{ ...job }]
    },
    graph: { edges: [{ from: 14, to: 13, kind: 'kolejności', reason: 'Wcześniejszy bilet' }], cycles: [] },
    problems: [{ type: 'long_wait', tickets: [14] }]
  }
}

export const worker = { agent: 'tester', path: 'D:/repos/sand', branch: 'fix/one',
  dispatchId: 'ctx_a', taskId: 'task_x' }

export function machine(id: string = 'peer'): Machine {
  return {
    id, name: id === 'peer' ? 'Windows' : 'Mac', detail: 'Test host', snapshot: sample(),
    workers: [{ ...worker }], worktrees: { 14: worker.path }
  }
}

export const environment = {
  id: 'peer', name: 'test peer', preferredEndpointId: 'preferred',
  endpoints: [
    { id: 'other', kind: 'websocket', endpoint: 'ws://unused.test:4321' },
    { id: 'preferred', kind: 'websocket', endpoint: 'ws://peer.test:5432' }
  ]
}

export function fakeCli(options: {
  paired?: boolean; bridge?: boolean; fail?: string; calls?: string[][]; peerReady?: boolean
} = {}): Cli {
  return (async (args: string[]) => {
    options.calls?.push(args)
    const command = args.slice(0, 2).join(' ')
    if (command === options.fail) throw new Error('test failure')
    if (command === 'environment list') return { environments: options.paired === false ? [] : [environment] }
    if (command === 'host name') return args.includes('--environment')
      ? { platform: process.platform === 'win32' ? 'darwin' : 'win32', machineName: 'Windows' }
      : { platform: process.platform, machineName: process.platform === 'win32' ? 'Windows' : 'Mac' }
    if (command === 'plugin list') return { plugins: [
      { pluginKey: 'local.machine-queue', isDev: !!options.bridge, status: 'running' }
    ] }
    if (command === 'worktree list') return { worktrees: [
      { hostId: 'local', id: 'workspace', path: worker.path, branch: 'refs/heads/fix/one' }
    ] }
    if (command === 'orchestration worker-list') return { workers: [] }
    if (command === 'plugin dev') return { result: args.includes('queue.local') ? sample() : { ok: true } }
    throw new Error('Unexpected CLI command')
  }) as Cli
}

// Node isolates test files. Replace only this process's execFile until this test ends.
export function stubProgram(ctx: TestContext, respond: (file: string, args: string[], options: {
  timeout: number; windowsHide: boolean; maxBuffer: number
}) => string) {
  const saved = childProcess.execFile
  ctx.after(() => {
    childProcess.execFile = saved
    syncBuiltinESMExports()
  })
  const fake = (file: string, args: string[], options: Parameters<typeof respond>[2],
                done: (error: null, result: { stdout: string }) => void) => {
    done(null, { stdout: respond(file, args, options) })
  }
  childProcess.execFile = fake as unknown as typeof saved
  syncBuiltinESMExports()
}

import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { cpuMonitor, processes, posix, system, windows } from './cpu.ts'
import { sample, stubProgram } from '../queue.fixture.ts'

test('POSIX and Windows samples use seconds and native parent IDs without reading commands', () => {
  const rows = posix('  441 11 1:15.24\n 12 441 1-01:00:00\nmalformed\n 14 441 00:01.00')
  assert.deepEqual(rows[0], { pid: 441, parent: 11, seconds: 75.24 })
  assert.equal(rows[1].seconds, 90000)
  assert.equal(rows.length, 3)
  const table = windows('  PID PPID PGID WINPID\n   441 12 441 1001 x\n', '1001 0 15\n502 1001 10\n')
  assert.equal(table.resolve(441), 1001)
  assert.equal(table.resolve(123), undefined)
  assert.deepEqual(table.rows[1], { pid: 502, parent: 1001, seconds: 10 })
})

test('injected platform readers resolve a shell PID on Windows and avoid mapping native PIDs', async () => {
  const called: string[] = []
  const read = async (command: string) => {
    called.push(command)
    return command.includes('powershell') ? '99 1 1' : '44 1 1 99'
  }
  assert.equal((await processes(read, 'win32', 'shell')).resolve(44), 99)
  assert.ok(called.some(path => path.includes('ps.exe')))
  assert.equal((await processes(read, 'win32', undefined)).resolve(99), 99)
  const linux = await processes(async () => '44 1 1:00', 'linux')
  assert.equal(linux.resolve(44), 44)
  assert.equal(linux.rows[0].seconds, 60)
})

test('measures system utilization and the process tree on the same capacity scale', async () => {
  let total = 1000
  let idle = 500
  let time = 0
  let seconds = 0
  const get = cpuMonitor(() => ({ logical: 4, total, idle }), async () => ({
    rows: [{ pid: 441, parent: 1, seconds }, { pid: 2, parent: 441, seconds: seconds / 2 },
      { pid: 3, parent: 33, seconds: 999 }], resolve: pid => pid
  }), () => time)
  const s = sample()
  const first = await get(s)
  assert.deepEqual(first.status.cpu, { logical: 4 })
  assert.equal(first.jobs.running[0].cpu_percent, undefined)
  total += 4000
  idle += 2200
  time += 1000
  seconds = 1
  const second = await get(s)
  assert.equal(second.status.cpu?.usage, 45)
  assert.equal(second.jobs.running[0].cpu_percent, 37.5)
  assert.equal(s.status.cpu, undefined)
  assert.equal(s.jobs.running[0].cpu_percent, undefined)
  s.jobs.running[0].pid++
  assert.equal((await get(s)).jobs.running[0].cpu_percent, undefined)
})

test('missing processes, restricted hosts and zero counters never report invented usage', async () => {
  const read = async () => { throw new Error('test failure') }
  const get = cpuMonitor(() => ({ logical: 1, total: 0, idle: 0 }), read, () => 0)
  const s = sample()
  assert.equal((await get(s)).jobs.running[0].cpu_percent, undefined)
  s.jobs.running = []
  assert.equal((await get(s)).status.cpu?.usage, undefined)
  const empty = cpuMonitor(() => ({ logical: 0, total: 0, idle: 0 }), read, () => 0)
  assert.equal((await empty(s)).status.cpu, undefined)
})

test('machine counters add idle and all time slices over logical processors only once', () => {
  const core = { times: { user: 12, idle: 5, sys: 7, irq: 2, nice: 4 } }
  assert.deepEqual(system([core, core]), { logical: 2, total: 60, idle: 10 })
  assert.deepEqual(system([]), { logical: 0, idle: 0, total: 0 })
})

test('the native counter reader requests only IDs and times and keeps the helper window hidden', async ctx => {
  stubProgram(ctx, (file, args, options) => {
    assert.equal(file, '/bin/ps')
    assert.deepEqual(args, ['-ax', '-o', 'pid=,ppid=,time='])
    assert.ok(options.windowsHide && options.maxBuffer > 0 && options.timeout > 0)
    return '441 11 1:15.24'
  })
  const table = await processes(undefined, 'darwin')
  assert.deepEqual(table.rows, [{ pid: 441, parent: 11, seconds: 75.24 }])
})

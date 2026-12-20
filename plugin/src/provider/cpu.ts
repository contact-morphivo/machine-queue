import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { hoursPerDay, minute, percent, precision, second, timeout, limits } from '../constants.ts'
import type { Job, Snapshot } from '../protocol.ts'
import { bash } from './service.ts'

type ProcessRow = { pid: number; parent: number; seconds: number }
type Table = { rows: ProcessRow[]; resolve: (pid: number) => number | undefined }
type Totals = { logical: number; total: number; idle: number }
type Read = (program: string, args: string[]) => Promise<string>
const units = minute / second
const unchanged = (pid: number) => pid
const round = (n: number) => Math.round(n * precision) / precision

export function posix(text: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of text.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):([\d.]+)\s*$/.exec(line)
    if (!row) continue
    const [, pid, parent, days, hours, minutes, seconds] = row
    const fullHours = Number(days ?? 0) * hoursPerDay + Number(hours ?? 0)
    rows.push({ pid: Number(pid), parent: Number(parent),
      seconds: (fullHours * units + Number(minutes)) * units + Number(seconds) })
  }
  return rows
}

export function windows(mapping: string | undefined, counters: string): Table {
  const native = new Map<number, number>()
  for (const line of mapping?.split('\n') ?? []) {
    const row = /^\s*(\d+)\s+\d+\s+\d+\s+(\d+)\s*/.exec(line)
    if (row) native.set(Number(row[1]), Number(row[2]))
  }
  const rows = counters.trim().split('\n').map(line => {
    const [pid, parent, seconds] = line.trim().split(/\s+/).map(Number)
    return { pid, parent, seconds }
  }).filter(row => Number.isFinite(row.seconds))
  return { rows, resolve: mapping === undefined ? unchanged : pid => native.get(pid) }
}

const readCounters: Read = async (program, args) => (await promisify(execFile)(program, args, {
  timeout: timeout.cli, maxBuffer: limits.cliBytes, windowsHide: true
})).stdout

// Only IDs and elapsed CPU times leave the OS. Commands, arguments and environments stay private.
const windowsTimes = 'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime | ' +
  'ForEach-Object { "{0} {1} {2}" -f $_.ProcessId,$_.ParentProcessId,' +
  '([TimeSpan]::FromTicks($_.KernelModeTime + $_.UserModeTime).TotalSeconds.ToString([cultureinfo]::InvariantCulture)) }'

export async function processes(read: Read = readCounters, platform = process.platform, shell?: string): Promise<Table> {
  if (platform !== 'win32') return { rows: posix(await read('/bin/ps', ['-ax', '-o', 'pid=,ppid=,time='])), resolve: unchanged }
  const mapping = shell && await read(join(dirname(shell), '..', 'usr', 'bin', 'ps.exe'), ['-e'])
  return windows(mapping, await read('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsTimes]))
}

export function system(cores: Pick<ReturnType<typeof cpus>[number], 'times'>[] = cpus()): Totals {
  const idle = cores.reduce((sum, cpu) => sum + cpu.times.idle, 0)
  const total = cores.reduce((sum, cpu) => sum + Object.values(cpu.times).reduce((a, b) => a + b, 0), 0)
  return { logical: cores.length, idle, total }
}

function tree(job: Job, table: Table) {
  const root = table.resolve(job.pid)
  const found = new Map<number, number>()
  if (!root || !table.rows.some(row => row.pid === root)) return found
  const queue = [root]
  for (const pid of queue) {
    if (found.has(pid)) continue
    const current = table.rows.find(row => row.pid === pid)!
    found.set(pid, current.seconds)
    for (const child of table.rows) if (child.parent === pid) queue.push(child.pid)
  }
  return found
}

function usage(previous: Map<number, number> | undefined, now: Map<number, number>, interval: number) {
  if (!previous || !interval || !now.size) return
  let sum = 0
  let known = false
  for (const [pid, seconds] of now) {
    const old = previous.get(pid)
    if (old === undefined || old > seconds) continue
    known = true
    sum += seconds - old
  }
  if (known) return Math.min(percent, round(sum * percent / interval))
}

export function cpuMonitor(totals = system, inspect: () => Promise<Table> = () => processes(
    readCounters, process.platform, process.platform === 'win32' ? bash() : undefined), now = () => performance.now()) {
  let prior: Totals | undefined
  let previous = new Map<string, Map<number, number>>()
  let at = 0
  return async (s: Snapshot): Promise<Snapshot> => {
    const counters = s.jobs.running.some(j => j.alive) ? await inspect().catch(() => undefined) : undefined
    const current = totals()
    if (!current.logical) return s
    const time = now()
    const interval = (time - at) * current.logical / second
    const cpu: NonNullable<Snapshot['status']['cpu']> = { logical: current.logical }
    if (prior?.logical === current.logical && current.total > prior.total) {
      const idle = (current.idle - prior.idle) / (current.total - prior.total)
      if (idle >= 0 && idle <= 1) cpu.usage = round(percent * (1 - idle))
    }
    const next = new Map<string, Map<number, number>>()
    const running = s.jobs.running.map(job => {
      if (!counters || !job.alive) return job
      const id = [job.ticket, job.pid, job.since].join('/')
      const observed = tree(job, counters)
      next.set(id, observed)
      const value = usage(previous.get(id), observed, interval)
      return value === undefined ? job : { ...job, cpu_percent: value }
    })
    prior = current
    at = time
    previous = next
    return { ...s, status: { ...s.status, cpu }, jobs: { ...s.jobs, running } }
  }
}

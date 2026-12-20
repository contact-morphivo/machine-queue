// Track added locations from git diff --unified=0. New files outside the index have no hunks.
export function changes(diff, untracked = []) {
  const hunks = new Map()
  let file
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) file = line.slice(4).replace(/^b\//, '').trimEnd()
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!match || !file) continue
    const start = Number(match[1])
    const ranges = hunks.get(file) ?? []
    ranges.push([start, start + Number(match[2] ?? 1)])
    hunks.set(file, ranges)
  }
  return (path, line) => untracked.includes(path) ||
    !!hunks.get(path)?.some(([start, end]) => start <= line && line < end)
}

const percent = values => values.length ? Math.floor(values.filter(Boolean).length * 10000 / values.length) / 100 : 100

export function totals(files, changed) {
  const buckets = new Map()
  const added = []
  const missed = []
  for (const { path, component, lines, branches } of files) {
    for (const key of ['all', component]) {
      const bucket = buckets.get(key) ?? { lines: [], branches: [] }
      bucket.lines.push(...lines.map(([, covered]) => covered))
      bucket.branches.push(...branches)
      buckets.set(key, bucket)
    }
    for (const [line, covered] of lines) {
      if (!changed(path, line)) continue
      added.push(covered)
      if (!covered) missed.push(path + ':' + line)
    }
  }
  const coverage = {}
  for (const [key, bucket] of buckets) {
    coverage[key] = { lines: percent(bucket.lines), branches: percent(bucket.branches) }
  }
  return { coverage, changedLines: percent(added), locations: added.length, missed }
}

function bound(errors, name, actual, limit, lower = false) {
  if (!Number.isFinite(actual) || !Number.isFinite(limit) || (lower ? actual < limit : actual > limit)) {
    errors.push(`${name} = ${actual} (required ${lower ? '>=' : '<='} ${limit})`)
  }
}

function compare(limits, actual, bothDirections) {
  const errors = []
  const keys = (first, second) => Object.keys(bothDirections ? { ...first, ...second } : first)
  for (const key of keys(limits.max, actual.max)) bound(errors, key, actual.max[key], limits.max[key])
  for (const key of keys(limits.coverage, actual.coverage)) {
    for (const metric of ['lines', 'branches']) {
      bound(errors, key + '.' + metric, actual.coverage[key]?.[metric], limits.coverage[key]?.[metric], true)
    }
  }
  bound(errors, 'changedLines', actual.changedLines, limits.changedLines, true)
  return errors
}

export function audit(old, next) {
  const errors = compare(old, next, false)
  bound(errors, 'functionLimit', next.functionLimit, old.functionLimit)
  bound(errors, 'fastMilliseconds', next.fastMilliseconds, old.fastMilliseconds)
  return errors
}

export function problems(limits, actual) {
  const errors = compare(limits, actual, true)
  bound(errors, 'complexity', actual.max.complexity, limits.functionLimit)
  bound(errors, 'fastMilliseconds', actual.fastMilliseconds, limits.fastMilliseconds - 1)
  bound(errors, 'functionLimit', limits.functionLimit, 15)
  bound(errors, 'fastMilliseconds', limits.fastMilliseconds, 60_000)
  bound(errors, 'changedLines', limits.changedLines, 90, true)
  bound(errors, 'all.lines', limits.coverage.all?.lines, 85, true)
  return errors
}

export function tighten(limits, actual) {
  const next = structuredClone(limits)
  for (const [key, value] of Object.entries(actual.max)) next.max[key] = Math.min(value, limits.max[key])
  for (const [key, value] of Object.entries(actual.coverage)) {
    for (const metric of ['lines', 'branches']) {
      next.coverage[key][metric] = Math.max(value[metric], limits.coverage[key][metric])
    }
  }
  return next
}

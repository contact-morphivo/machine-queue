import { strict as assert } from 'node:assert'
import { buildSync } from 'esbuild'
import { text } from '../../tools/shared.mjs'
import { snapshot } from '../../plugin/src/provider/http.ts'
import { connect } from '../../plugin/src/worker.ts'
import { mockOrca } from '../../plugin/src/worker.fixture.ts'
import { fakeCli } from '../../plugin/src/queue.fixture.ts'
import { panelDOM } from '../../plugin/src/panel/dom.fixture.ts'
import { inspect, localMorning } from './screen.mjs'
import { scenes } from './scenes.mjs'

const read = file => text(new URL(file, import.meta.url))
const workspace = (project, actor) => '/demo/' + project + '/' + actor

function machine([name, state]) {
  const jobs = [...state.jobs.running, ...state.jobs.waiting]
  const path = job => workspace(job.project_id, job.actor)
  const owners = new Map(jobs.map(job => [job.dispatchId, job]))
  const workers = [...owners.values()].map(job => ({
    agent: job.actor, path: path(job), branch: job.project_id,
    dispatchId: job.dispatchId, taskId: 'task_' + job.actor
  }))
  const worktrees = Object.fromEntries(jobs.map(job => [job.ticket, path(job)]))
  return { id: name, name, detail: name, workers, worktrees, snapshot: snapshot(state) }
}

async function capture(story) {
  const frames = {}
  const host = mockOrca()
  for (const [id, state] of Object.entries(story.history)) {
    const agents = new Map(state.history.map(job => [job.actor, job.project_id]))
    for (const [actor, project] of agents) {
      host.spaces.push({ id: 'demo-' + actor, name: project, hostId: 'runtime:' + id,
        path: workspace(project, actor) })
    }
  }
  let rows = story.parallel
  const source = { read: async () => Object.entries(rows).map(machine), close() {} }
  const stop = connect(host.api, source, fakeCli({ paired: false }))
  try {
    for (const [step, samples] of Object.entries(story)) {
      rows = samples
      frames[step] = structuredClone(await host.read('en'))
      if (step === 'question') {
        const request = { machine: 'Beacon', workspace: 'demo-mira', reviewId: samples.Beacon.reviews[0].id }
        assert.ok(!(await host.focus({ ...request, workspace: 'demo-kai' })).ok)
        assert.ok((await host.focus(request)).ok)
      }
    }
  } finally {
    stop()
  }
  assert.deepEqual(host.opened, ['demo-mira'])
  assert.deepEqual(Object.keys(frames), Object.keys(scenes))
  assert.ok(!/"(token|verifier|argv|cwd|credentials|payload|env)"\s*:/.test(JSON.stringify(frames)))
  return frames
}

async function verify(t, frames) {
  const local = localMorning(frames)
  assert.equal(new Date(local.parallel[0].snapshot.status.sampled_at * 1000).getHours(), 9)
  for (const [step, scene] of Object.entries(scenes)) {
    const { doc, get, click } = panelDOM(t)
    const opened = []
    await inspect(doc, local[step], scene, 'en', async request => {
      opened.push(request.workspace)
      return { ok: true }
    })
    assert.equal(get('#machines [aria-pressed=true]').dataset.key, scene.host)
    assert.equal(get('#feedback').textContent, '')
    assert.ok(get('#mode').disabled)
    if (step === 'parallel') {
      assert.equal(get('#runningCount').textContent, '2')
      assert.equal(get('#waitingCount').textContent, '1')
      click('#waiting .ticket')
      assert.ok(!get('#waiting .jobDetails').hidden)
      assert.match(get('#waiting .owner').textContent, /kai/i)
      click('#waiting .owner button')
      assert.deepEqual(opened, ['demo-kai'])
      click('#machines [data-key=Beacon]')
      assert.ok(!get('#emptyQueue').hidden)
    }
    if (step === 'question') {
      assert.equal(get('#showReviews').dataset.problems, '1')
      assert.match(get('#inbox').textContent, /blue cover/)
      click('#inbox .openWorker')
      assert.deepEqual(opened, ['demo-mira'])
      click('#showQueue')
      assert.ok(!get('#overview').hidden)
      assert.equal(get('#waitingCount').textContent, '3')
    }
    if (step === 'decision') assert.equal(get('#allLinks').getAttribute('aria-pressed'), 'true')
    if (step === 'shortest') assert.equal(get('#mode').value, 'shortest')
    if (scene.expand) {
      assert.ok(!get('#running .jobDetails').hidden)
      assert.match(get('#running .progress').textContent, /Scenes/)
    }
    if (step === 'history') {
      assert.equal(doc.querySelectorAll('#historyList .outcome').length, 3)
      assert.match(get('#historyList').textContent, /Measure frame times/)
    }
  }
}

function sidebar() {
  const css = read('../../plugin/src/panel/panel.css') + read('host.css')
  return read('../../plugin/src/panel/panel.html')
    .replace('<link rel="stylesheet" href="./panel.css">', () => '<style>' + css + '</style>')
    .replace('<script type="module" src="./panel.ts"></script>', '')
}

export async function replay(t, story) {
  const frames = await capture(story)
  await verify(t, frames)
  // Prevent the product's auto-start. The demo supplies the document and a read-only transport.
  const bundle = buildSync({
    entryPoints: ['tests/demo/player.mjs'], bundle: true, platform: 'browser', write: false,
    // The static viewer has no dependency on the editor's generated TypeScript configuration.
    tsconfigRaw: {},
    minify: true, define: { document: 'undefined' }
  })
  assert.deepEqual(bundle.warnings, [], 'The browser demo must build without generated Orca types')
  const data = JSON.stringify({ frames, sidebar: sidebar() }).replaceAll('<', '\\u003c')
  return read('index.html').replace('/* style */', () => read('player.css'))
    .replace('<!-- samples -->', () => data)
    .replace('/* player */', () => bundle.outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script'))
}

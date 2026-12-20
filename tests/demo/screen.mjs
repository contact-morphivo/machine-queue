import { panel } from '../../plugin/src/panel/panel.ts'

// Read a frozen sample. Keep the date and clock labels in the presenter's time zone.
export function localMorning(frames) {
  const start = frames.parallel[0].snapshot.status.sampled_at
  const origin = new Date(start * 1000)
  const offset = new Date(origin.getUTCFullYear(), origin.getUTCMonth(), origin.getUTCDate(),
    origin.getUTCHours()).getTime() / 1000 - start
  const timestamps = /(^since$|^born$|_at$|_since$|^queued$|^owner_seen$|^estimated_(start|end)$|^forecast_end$|^first_shared_start$)/
  return JSON.parse(JSON.stringify(frames), (key, value) =>
    typeof value === 'number' && timestamps.test(key) ? value + offset : value)
}

const refuse = async () => ({ ok: false, message: 'Offline replay' })

// The same entry point renders the test DOM and the standalone replay.
export async function inspect(doc, machines, scene, locale, focus) {
  const update = panel(doc, async () => structuredClone(machines), refuse, refuse, focus, locale, refuse)
  await update()
  const get = selector => doc.querySelector(selector)
  get('#machines [data-key="' + scene.host + '"]').click()
  if (scene.tab) get(scene.tab).click()
  if (scene.graph) {
    get('#actual').click()
    get('#allLinks').click()
  }
  if (scene.expand) get('#bars [data-key="' + scene.expand + '"] .ticket').click()
  const lock = () => {
    for (const control of doc.querySelectorAll('input, select, .estimate, .priority, .editEstimate, #keep button')) {
      control.disabled = true
    }
  }
  lock()
  doc.addEventListener('click', lock)
  const main = get('main')
  main.scrollTop = 0
  if (scene.graph) {
    const graph = get('#graph').getBoundingClientRect()
    main.scrollTop = Math.max(0, graph.bottom - main.getBoundingClientRect().bottom)
  }
}

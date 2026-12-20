import { inspect, localMorning } from './screen.mjs'
import { scenes } from './scenes.mjs'

const strings = {
  en: {
    demo: 'Agent demo', agents: 'Agents', back: 'Back', next: 'Next', restart: 'Start over',
    play: 'Play', pause: 'Pause', step: 'Step', idle: 'Idle', active: 'Running', waiting: 'Waiting',
    done: 'Complete', review: 'Needs you', conversation: 'Simulated workspace', close: 'Close',
    answer: 'Choose blue and continue',
    note: 'Offline replay of a system test. The services use real queue rules and SQLite. The agents, hardware and clock are simulated. The panel is read-only.'
  },
  pl: {
    demo: 'Demo agentów', agents: 'Agenci', back: 'Wstecz', next: 'Dalej', restart: 'Od początku',
    play: 'Odtwórz', pause: 'Pauza', step: 'Krok', idle: 'Bez zadań', active: 'W toku', waiting: 'Czeka',
    done: 'Gotowe', review: 'Czeka na Ciebie', conversation: 'Symulowana rozmowa z agentem', close: 'Zamknij',
    answer: 'Wybieram niebieską, przejdź dalej',
    note: 'Zapis testu systemowego. Serwisy używają rzeczywistych reguł kolejki i SQLite. Agenci, sprzęt i zegar są symulowane. Panel działa offline, tylko do odczytu.'
  }
}

export function mount(doc, clock = globalThis, display) {
  const get = selector => doc.querySelector(selector)
  const write = (selector, value) => { get(selector).textContent = value }
  const { frames, sidebar } = JSON.parse(get('#data').textContent)
  const samples = localMorning(frames)
  const steps = Object.keys(scenes)
  const last = steps.length - 1
  const language = get('#language')
  const index = get('#index')
  const panel = get('#panel')
  const dialog = get('#workspace')
  const autoplayMs = 9000
  let position = 0
  let timer
  language.value = doc.defaultView.navigator.language.startsWith('pl') ? 'pl' : 'en'
  const ui = () => strings[language.value]

  function status(snapshot, actor) {
    const owns = job => job.actor === actor
    if (snapshot.reviews.some(review => review.requester === actor)) return 'review'
    if (snapshot.jobs.running.some(owns)) return 'active'
    if (snapshot.jobs.waiting.some(owns)) return 'waiting'
    return snapshot.history.some(owns) ? 'done' : 'idle'
  }

  function roster(rows) {
    const list = get('#roster')
    list.replaceChildren()
    for (const host of rows) {
      const final = samples.history.find(row => row.id === host.id)
      const agents = new Set(final.snapshot.history.map(job => job.actor).sort())
      for (const actor of agents) {
        const row = doc.createElement('div')
        row.dataset.state = status(host.snapshot, actor)
        for (const text of [actor, host.name, ui()[row.dataset.state]]) {
          const cell = doc.createElement('span')
          cell.textContent = text
          row.append(cell)
        }
        list.append(row)
      }
    }
  }

  function pause() {
    clock.clearTimeout(timer)
    timer = undefined
    write('#play b', ui().play)
    write('#play span', '▶')
  }

  function play() {
    if (position === last) show(0)
    write('#play b', ui().pause)
    write('#play span', 'Ⅱ')
    timer = clock.setTimeout(() => {
      show(position + 1)
      if (position < last) play()
    }, autoplayMs)
  }

  function skip(event) {
    if (dialog.open || event.target.closest('input, select, [role=separator]')) return
    const delta = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
    if (delta && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault()
      show(Math.max(0, Math.min(last, position + delta)))
    }
  }

  function workspace(rows, request) {
    const host = rows.find(row => row.id === request.machine)
    const space = host?.spaces.find(item => item.id === request.workspace)
    const worker = space && host.workers.find(item => item.path === space.path)
    if (!worker) return { ok: false, message: ui().idle }
    pause()
    const { jobs, reviews } = host.snapshot
    const owns = item => item.dispatchId === worker.dispatchId
    const review = reviews.find(owns)
    write('#person', worker.agent + ' · ' + space.name + ' · ' + host.name)
    write('#question', review?.question ?? '')
    get('#tasks').replaceChildren()
    for (const job of [...jobs.running, ...jobs.waiting].filter(owns)) {
      const item = doc.createElement('li')
      item.textContent = '#' + job.ticket + '  ' + job.display_name
      get('#tasks').append(item)
    }
    get('#answer').hidden = !review
    dialog.showModal()
    return { ok: true }
  }

  function renderPanel(rows, scene, locale, open) {
    // A fresh document makes backwards jumps independent of earlier panel selections.
    panel.onload = async () => {
      const target = panel.contentDocument
      await inspect(target, rows, scene, locale, open)
      target.addEventListener('pointerdown', pause)
      target.addEventListener('keydown', skip)
    }
    panel.srcdoc = sidebar
  }

  function show(n) {
    pause()
    position = n
    const scene = scenes[steps[n]]
    const rows = samples[steps[n]]
    const [heading, description, tip] = scene[language.value]
    const stamp = new Date(rows[0].snapshot.status.sampled_at * 1000)
    write('#clock', stamp.toTimeString().slice(0, 5))
    write('#machine', scene.host)
    write('h1', heading)
    write('#story', description)
    write('#try', tip)
    write('code', scene.action)
    write('#next b', n === last ? ui().restart : ui().next)
    write('#next span', n === last ? '↺' : '→')
    get('#back').disabled = n === 0
    index.selectedIndex = n
    write('#jump span', ui().step + ' ' + (n + 1) + ' / ' + steps.length)
    for (const [i, button] of [...get('#steps').children].entries()) {
      button.setAttribute('aria-current', i === n ? 'step' : 'false')
      button.classList.toggle('past', i < n)
    }
    roster(rows)
    const render = display ?? renderPanel
    render(rows, scene, language.value, async request => workspace(rows, request))
  }

  function translate() {
    doc.documentElement.lang = language.value
    doc.title = 'Machine Queue · ' + ui().demo
    for (const key of ['demo', 'agents', 'note', 'conversation', 'answer']) write('#' + key, ui()[key])
    get('#close').setAttribute('aria-label', ui().close)
    write('#back b', ui().back)
    index.setAttribute('aria-label', ui().step)
    index.replaceChildren()
    get('#steps').replaceChildren()
    for (const [i, key] of steps.entries()) {
      const label = ui().step + ' ' + (i + 1) + ' / ' + steps.length
      const option = doc.createElement('option')
      option.textContent = (i + 1) + ' · ' + scenes[key][language.value][0]
      option.value = key
      option.title = scenes[key][language.value][0]
      index.append(option)
      const button = doc.createElement('button')
      button.title = label + ' · ' + option.title
      button.setAttribute('aria-label', button.title)
      button.onclick = () => show(i)
      get('#steps').append(button)
    }
    show(position)
  }

  language.onchange = translate
  index.onchange = () => show(index.selectedIndex)
  get('#next').onclick = () => show(position === last ? 0 : position + 1)
  get('#back').onclick = () => show(position - 1)
  get('#play').onclick = () => timer ? pause() : play()
  get('#close').onclick = () => dialog.close()
  get('#answer').onclick = () => { dialog.close(); show(position + 1) }
  doc.addEventListener('keydown', skip)
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) pause() })
  translate()
}

if (globalThis.document) mount(globalThis.document)

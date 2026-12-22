import { test } from 'node:test'
import { setLanguage } from '../messages.ts'
setLanguage('pl')
import { strict as assert } from 'node:assert'
import { job, sample } from '../queue.fixture.ts'
import { age, attempt, brief, category, clockTime, edgeReason, editStamp, explanation, help, problem, reservation, title } from './labels.ts'

test('job summaries prefer explicit fields, split legacy display names and leave technical labels alone', () => {
  const legacy = { ...job, display_name: 'Export · Check totals' }
  assert.deepEqual(brief(legacy), { name: 'Export', description: 'Check totals' })
  assert.deepEqual(brief({ ...legacy, description: ' Verify. ' }), { name: legacy.display_name, description: 'Verify.' })
  assert.deepEqual(brief({ ...job, label: legacy.display_name }), { name: legacy.display_name, description: '' })
  assert.deepEqual(brief({ ...job, description: job.label }), { name: job.label, description: '' })
})

test('job starts use the same local clock format as the timeline', () => {
  assert.equal(clockTime(new Date(2026, 0, 5, 15, 3).getTime() / 1000), '15:03')
})

test('describes the host budget, the manual blocker and who last changed a setting', () => {
  const reason = (why: string) => explanation({ ...job, waits_for: [], why }, true)
  assert.match(reason('all CPU reserved for the user'), /użytkownika/)
  assert.match(reason('needs 12 cores of 6'), /12.*6/)
  assert.equal(editStamp(null, 10), '')
  assert.match(editStamp('mcp:coordinator', 1_800_000_000), /mcp:coordinator · /)
  assert.equal(editStamp('Alex'), 'Ostatnia zmiana · Alex')
  setLanguage('en')
  assert.match(reason('needs 12 cores of 6'), /12.*6/)
  assert.match(reason('all CPU reserved for the user'), /user/)
  const edge = { from: 14, to: 13, kind: 'order', reason: 'Okno testu ręcznego wstrzymuje kolejkę' }
  assert.match(edgeReason(edge, sample()), /manual test/)
  edge.reason = 'Zadanie ręczne wstrzymuje kolejkę'
  assert.match(edgeReason(edge, sample()), /manual job/)
  edge.reason = 'Pierwszeństwo zadania ręcznego'
  assert.match(edgeReason(edge, sample()), /manual job takes precedence/)
  setLanguage('pl')
})

test('retry status distinguishes a discarded measurement from a GPU wait and includes the competing PID', () => {
  const task = { ...job, attempt: 2, attempt_limit: 3, competing_pids: [4200] }
  assert.equal(attempt(job), '')
  assert.equal(attempt({ ...task, attempt_limit: 1 }), '')
  assert.match(attempt({ ...task, retry_state: 'waiting' }), /2\/3.*Czeka.*4200/)
  assert.match(attempt({ ...task, retry_state: 'contaminated' }), /zakłócony/)
  assert.equal(attempt({ ...task, competing_pids: [] }), 'Próba 2/3')
})

test('a provider can distinguish an untracked build from a competing game', () => {
  const task = { ...job, class: 'build', attempt: 2, attempt_limit: 3, retry_reason: 'outside_build', competing_pids: [812] }
  assert.equal(category(task), 'Kompilacja')
  assert.equal(attempt({ ...task, retry_state: 'waiting' }), 'Próba 2/3 · Czeka na koniec kompilacji poza kolejką · PID 812')
  const blocked = { ...job, waits_for: [], why: 'unregistered build active' }
  assert.match(explanation(blocked, true), /kompilacji poza kolejką/)
  setLanguage('en')
  assert.equal(category(task), 'Build')
  assert.match(attempt({ ...task, retry_state: 'contaminated' }), /interrupted.*[Bb]uild.*812/)
  assert.match(explanation(blocked, true), /build outside the queue/)
  setLanguage('pl')
})

test('uses server sample time and separates resources from priorities', () => {
  assert.equal(age(90, 100), '0:00')
  assert.equal(age(4705, 500), '1:10:05')
  assert.equal(age(4705, 500, 'minutes'), '70:05')
  assert.equal(age(562, 500), '1:02')
  assert.equal(category(job), 'Testy')
  assert.equal(category({ ...job, class: 'custom' }), 'custom')
  const scoped = { ...job, project_id: 'photo', class: 'timing' }
  assert.equal(category(scoped), 'timing')
  assert.equal(category({ ...scoped, type_labels: { en: 'Preview' } }), 'Preview')
  assert.equal(category({ ...scoped, type_labels: { en: 'Preview', pl: 'Podgląd' } }), 'Podgląd')
  assert.equal(category({ ...scoped, light: true }), 'timing · Lekkie')
  assert.equal(category({ ...job, light: false }), 'Testy')
  assert.equal(title(job), '#14 · Batch 14')
  assert.deepEqual(reservation(job), { cpu: 'CPU × 4', ram: 'RAM 6 GB', gpu: 'GPU × 1' })
  assert.equal(reservation({ ...job, cores: 0, mem_gb: 0, gpu_slots: 0 }).cpu, 'CPU × 0')
  assert.equal(reservation({ ...job, cores: null }).cpu, 'CPU × —')
})

test('renders provider reasons and never infers scheduling order', () => {
  const state = sample()
  assert.equal(explanation(job, true), 'Czeka na #13')
  assert.equal(help(job, state), 'Wcześniejszy bilet')
  assert.equal(explanation(job, false), 'Podzadanie #13')
  state.graph.edges = []
  assert.equal(help(job, state), '')
  assert.equal(explanation({ ...job, alive: false }, true), 'Nie wykryto procesu')
  const noTicket = { ...job, waits_for: [] }
  assert.equal(explanation(noTicket, false), '')
  assert.match(explanation({ ...noTicket, why: 'paused' }, true), /wznowienie/)
  assert.match(explanation({ ...noTicket, why: 'unfamiliar' }, true), /unfamiliar/)
  assert.match(explanation({ ...noTicket, why: '' }, true), /start/)
})

test('exclusive help names the ticket that holds or requests the machine, including both', () => {
  const state = sample()
  const edge = state.graph.edges[0]
  edge.reason = 'Pomiar lub inne zadanie wymaga wyłączności'
  const first = state.jobs.running[0]
  const second = state.jobs.waiting[0]
  first.exclusive = true
  assert.equal(edgeReason(edge, state), '#13 zajmuje maszynę na wyłączność.')
  assert.equal(help(second, state), edgeReason(edge, state))
  second.exclusive = true
  assert.equal(help(second, state), '#13 zajmuje maszynę na wyłączność. #14 też wymaga wyłączności.')
  first.exclusive = false
  assert.equal(help(second, state), '#14 wymaga wyłączności i czeka na zakończenie #13.')
  first.exclusive = true
  state.jobs.running = []
  state.jobs.waiting.push(first)
  setLanguage('en')
  assert.equal(help(second, state), '#13 and #14 both require exclusive access.')
  second.exclusive = false
  assert.equal(help(second, state), '#13 requires exclusive access.')
  setLanguage('pl')
})

test('describes all problem types including messages from a future service', () => {
  assert.match(problem({ type: 'cycle', tickets: [1, 2, 1] }), /#1 → #2 → #1/)
  assert.match(problem({ type: 'long_wait', tickets: [14] }), /ponad 20 min/)
  assert.match(problem({ type: 'long_wait', tickets: [14], waitMinutes: 45 }), /ponad 45 min/)
  assert.match(problem({ type: 'dead_pid', tickets: [2], pid: 321 }), /321/)
  assert.match(problem({ type: 'dead_wait', tickets: [2, 3] }), /martwy/)
  assert.equal(problem({ type: 'custom', tickets: [], message: 'custom' }), 'custom')
})

test('standalone workers, stopped attempts and human dependencies explain the state', () => {
  setLanguage('pl')
  const waiting = { ...job, waits_for:[], why:'Waiting for a human response' }
  assert.match(explanation(waiting,true),/odpowiedź/)
  assert.match(explanation({...job,state:'fencing'},false),/atrzym/)
  assert.match(explanation({...job,state:'granted'},false),/ruchami/)
  assert.match(explanation({...job,state:'uncertain',alive:false},false),/rezerwac/)
  assert.match(problem({type:'orphan',tickets:[34]}),/#34.*Orca/)
  assert.match(problem({type:'unconfirmed',tickets:[34]}),/#34.*rezerwac/)
  const state = sample()
  state.jobs.running[0].exclusive=true
  assert.match(edgeReason({...state.graph.edges[0],reason:'Exclusive access'},state),/#13/)
})

test('an unknown amount of RAM is not shown as a zero allocation', () => {
  setLanguage('pl')
  assert.equal(reservation({...job,mem_gb:null}).ram,'RAM —')
  assert.equal(explanation({...job,state:'waiting',waits_for:[],why:'Earlier reservation'},true),
    'Zasoby są zarezerwowane dla wcześniejszego zadania')
  const state = sample()
  const edge = {...state.graph.edges[0], reason:'Exclusive access'}
  assert.equal(edgeReason(edge,state),'Dostęp na wyłączność')
})

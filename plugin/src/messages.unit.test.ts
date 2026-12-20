import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { lang, setLanguage, t, reason } from './messages.ts'

test('language uses the Orca UI locale, supports explicit overrides and falls back to English', () => {
  for (const tag of ['pl-PL', 'PL', 'pl']) {
    setLanguage(tag)
    assert.equal(lang(), 'pl')
    assert.equal(t('queue'), 'Kolejka maszyny')
    assert.equal(t('needsYou'), 'Czeka na mnie')
    assert.doesNotMatch(t('predictedTime'), /priorytetów/)
    assert.equal(t('saveTime', 3), 'Zapisano czas dla #3.')
  }
  for (const tag of ['en-GB', 'de-DE', '', undefined]) {
    setLanguage(tag)
    assert.equal(lang(), 'en')
    assert.equal(t('queue'), 'Machine queue')
    assert.doesNotMatch(t('predictedTime'), /priorities/)
    assert.equal(reason('Pomiar lub inne zadanie wymaga wyłączności'), 'A job requires exclusive access')
  }
  setLanguage('pl-PL', 'en')
  assert.equal(lang(), 'en')
  setLanguage('en', 'pl')
  assert.equal(reason('Rodzic czeka na zakończenie dziecka'), 'Rodzic czeka na zakończenie dziecka')
  assert.equal(reason('custom'), 'custom')
})

test('standalone admission and fencing reasons use the Orca locale', () => {
  setLanguage('pl')
  assert.match(reason('Waiting for a human response'),/odpowiedź/)
  assert.match(reason('Waiting for prerequisites'),/zależn/)
  assert.match(reason('Keeping RAM free for the user'),/RAM dla użytkownika/)
  assert.match(reason('Needs 8 CPU threads. Queue limit 6'),/8.*6/)
  assert.match(reason('Operator pause'),/operator/)
  setLanguage('en')
  assert.equal(reason('Waiting for a human response'),'Waiting for a human response')
})

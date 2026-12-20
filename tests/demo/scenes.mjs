// Keys follow the recorder. Each caption explains one observation, never a new forecast.
export const scenes = {
  parallel: {
    host: 'Atlas', action: 'queue_submit',
    en: ['Two jobs start together', 'Ada uses six CPU threads to build libraries. Leo takes the other two for tests. Kai needs the machine to himself, so his measurement waits.', 'Open #3 to see what holds it up.'],
    pl: ['Dwa zadania ruszają razem', 'Ada kompiluje biblioteki na sześciu wątkach. Leo testuje dane na dwóch pozostałych. Kai potrzebuje maszyny na wyłączność, więc jego pomiar czeka.', 'Rozwiń #3 i sprawdź, co blokuje start.']
  },
  question: {
    host: 'Beacon', tab: '#showReviews', action: 'queue_submit · review',
    en: ['A question for you', 'Mira needs a decision about the cover. Three jobs on Beacon wait for an answer. The build on Atlas keeps running.', 'Open the studio workspace in the panel and choose blue in the simulated conversation.'],
    pl: ['Pytanie do człowieka', 'Mira czeka na decyzję o kolorze okładki. Od odpowiedzi zależą trzy zadania na Beacon. Kompilacja na Atlasie trwa dalej.', 'Otwórz „studio” w panelu i wybierz niebieską okładkę w symulowanej rozmowie.']
  },
  decision: {
    host: 'Beacon', graph: true, action: 'queue_answered · queue_set_priority',
    en: ['One answer unlocks three jobs', 'The reviewer chooses blue. Mira confirms the answer. The preview starts, and the coordinator gives the print export higher priority.', 'Follow the solid arrows from #2 and #3 to their shared prerequisite.'],
    pl: ['Jedna decyzja, trzy zadania', 'Wybieramy niebieską okładkę. Mira potwierdza decyzję, rusza podgląd, a koordynator podnosi priorytet eksportu do druku.', 'Ciągłe strzałki prowadzą od #2 i #3 do wspólnego warunku startu.']
  },
  shortest: {
    host: 'Beacon', action: 'queue_set_mode',
    en: ['The short check goes first', 'Beacon has one CPU thread. The coordinator switches it to shortest first. A one-minute contrast check runs before the four-minute export, despite its lower priority.', 'Compare scheduling on Beacon and Atlas. Only Beacon changed.'],
    pl: ['Krótki test ma pierwszeństwo', 'Beacon ma jeden wątek. Koordynator włącza tryb „najkrótsze najpierw”. Minutowy test kontrastu wyprzedza czterominutowy eksport mimo niższego priorytetu.', 'Porównaj tryby na obu maszynach. Zmiana dotyczy tylko Beacon.']
  },
  exclusive: {
    host: 'Atlas', action: 'queue_snapshot · exclusive',
    en: ['The GPU gets a quiet run', 'The tests finished five minutes ago. Now the build is done too. Kai can measure frame times without either job competing for resources.', 'The lock marks exclusive access. The first estimate is six minutes.'],
    pl: ['Maszyna na wyłączność', 'Testy skończyły się pięć minut temu. Teraz kończy się też kompilacja. Kai może zmierzyć czas renderowania klatek bez zakłóceń.', 'Kłódka oznacza wyłączność. Pierwsza estymata wynosi sześć minut.']
  },
  progress: {
    host: 'Atlas', expand: 3, action: 'queue_progress',
    en: ['20 of 100 scenes', 'Two minutes into the run, Kai has measured 20 scenes. The agent reports progress. The original forecast still points to 09:14.', 'Compare the scene count with the time spent on #3.'],
    pl: ['20 ze 100 scen', 'Po dwóch minutach Kai zmierzył 20 scen. Agent zgłasza postęp. Pierwsza prognoza nadal wskazuje koniec o 09:14.', 'Porównaj liczbę scen z czasem pracy zadania #3.']
  },
  revision: {
    host: 'Atlas', expand: 3, action: 'queue_set_estimate',
    en: ['Four more minutes', 'Kai revises the total to ten minutes, give or take one. The predicted finish moves from 09:14 to 09:18. The uncertainty band spans 09:17 to 09:19.', 'Go back one step to compare both forecasts at 09:10.'],
    pl: ['Cztery minuty dłużej', 'Kai zmienia estymatę całości na dziesięć minut z minutą marginesu. Prognoza końca przesuwa się z 09:14 na 09:18. Cieniowanie pokazuje zakres od 09:17 do 09:19.', 'Cofnij się o krok i porównaj obie prognozy z 09:10.']
  },
  recovery: {
    host: 'Atlas', expand: 3, action: 'SQLite · queue_progress',
    en: ['Restart without a rerun', 'The queue service on Atlas restarts and reopens its database. The simulated supervisor keeps the job alive. Kai reports scene 40 on the same attempt.', 'Check the start time on #3. It is still 09:08.'],
    pl: ['Restart bez powtórki', 'Serwis na Atlasie uruchamia się ponownie i otwiera swoją bazę. Symulowany proces nadzorujący utrzymuje zadanie. Kai zgłasza scenę 40 w tej samej próbie.', 'Sprawdź godzinę startu #3. To nadal 09:08.']
  },
  history: {
    host: 'Atlas', tab: '#showHistory', action: 'GET /api/snapshot',
    en: ['Six jobs complete', 'Kai waited eight minutes and ran for ten. The revised estimate was exact. History keeps the first estimate too, so the next agent can learn from the difference.', 'Switch to Beacon to see the other three results.'],
    pl: ['Sześć zadań zakończonych', 'Kai czekał osiem minut i pracował dziesięć. Poprawiona estymata była trafna. Historia zachowuje też pierwszą, żeby kolejny agent mógł wyciągnąć wnioski.', 'Przełącz się na Beacon, aby zobaczyć pozostałe trzy wyniki.']
  }
}

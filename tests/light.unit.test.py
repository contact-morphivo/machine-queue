from unittest import TestCase
from unittest.mock import Mock

from omq.light import FULL, LIGHT_LIMIT, LIGHT_RESOURCES, LIGHT_SECONDS, advance, classify, restore, unreserved
from support import job


def light(number, **values):
    return job(number, light=True, **values)


class Light(TestCase):
    def test_only_a_short_lone_step_stays_light_and_a_refusal_says_why(self):
        for row in (light(1), light(2, estimate_seconds=LIGHT_SECONDS, **LIGHT_RESOURCES), job(3)):
            with self.subTest(row=row):
                before = dict(row)
                classify(row, [])
                self.assertEqual(row, before)
        refusals = ((dict(parent=9), "nested"), (dict(depends=[1]), "prerequisites"),
                    (dict(review={"state": "pending"}), "review"), (dict(exclusive=True), "Exclusive"),
                    (dict(window=True), "window"), (dict(offscreen=True), "off-screen"),
                    (dict(cores=LIGHT_RESOURCES["cores"] + 1), "at most 2 cores"), (dict(gpu_slots=1), "no GPU"),
                    (dict(mem_gb=LIGHT_RESOURCES["mem_gb"] + 1), "GB of RAM"),
                    (dict(estimate_seconds=None), "estimate"), (dict(estimate_seconds=LIGHT_SECONDS + 1), "estimate"))
        for change, message in refusals:
            with self.subTest(change=change):
                row = light(5, **change)
                classify(row, [])
                self.assertFalse(row["light"])
                self.assertRegex(row["light_declined"], message)
                self.assertNotIn("light_deferred", row)
        full = [light(n, state="running") for n in range(1, LIGHT_LIMIT + 1)]
        row = light(9)
        classify(row, full)
        self.assertEqual((row["light_declined"], row["light_deferred"]), (FULL, True))
        classify(row := light(9), full[1:] + [dict(full[0], light_converted=True)])
        self.assertTrue(row["light"])

    def test_light_work_turns_ordinary_after_its_limit_and_both_sides_record_the_overlap(self):
        store = Mock()
        work = light(1, state="running", attempt_since=100)
        measure = job(2, state="running", exclusive=True, measurement=True)
        session = job(3, state="running", exclusive=True, manual=True)
        rows = [work, measure, session, job(4, state="running"), light(5, state="waiting"), job(6, exclusive=True)]
        self.assertTrue(unreserved(work))
        advance(store, rows, 100 + LIGHT_SECONDS - 1)
        self.assertEqual((work["overlapped"], measure["light_overlap"], session["light_overlap"]), ([2, 3], [1], [1]))
        self.assertNotIn("light_converted", work)
        self.assertNotIn("overlapped", rows[4])
        self.assertNotIn("light_overlap", rows[5])
        self.assertEqual(store.save.call_count, 4)
        advance(store, rows, 100 + LIGHT_SECONDS)
        self.assertTrue(work["light_converted"])
        self.assertFalse(unreserved(work))
        self.assertEqual([c.args[1] for c in store.save.call_args_list[4:]], ["light_converted"])
        advance(store, rows, 100 + 2 * LIGHT_SECONDS)
        self.assertEqual(store.save.call_count, 5)
        self.assertFalse(unreserved(job(7)) or unreserved(dict(work, light="yes")))

    def test_a_ticket_deferred_by_the_light_limit_turns_light_when_a_slot_frees(self):
        store = Mock()
        full = [light(n, state="running") for n in range(1, LIGHT_LIMIT + 1)]
        early, late = light(10, priority=3, queued=50), light(11)
        for row in (early, late):
            classify(row, full)
        later = full + [early, late]
        restore(store, later, 200)
        self.assertFalse(early["light"] or late["light"])
        full[0]["light_converted"] = True
        for blocker in (job(20, state="running", manual=True, exclusive=True),
                        job(20, state="granted", measurement=True, exclusive=True)):
            with self.subTest(blocker=blocker):
                restore(store, later + [blocker], 200)
                self.assertFalse(early["light"])
        restore(store, later + [job(21, manual=True), job(22, light_deferred=True, light_declined=FULL, attempt=1)], 200)
        self.assertEqual((early["light"], early["light_deferred"], early["ticket"], early["queued"], early["priority"]),
                         (True, False, 10, 50, 3))
        self.assertNotIn("light_declined", early)
        self.assertFalse(late["light"])
        store.save.assert_called_once_with(early, "light_restored", 200)
        late["estimate_seconds"] = LIGHT_SECONDS + 1
        full[1]["light_converted"] = True
        restore(store, later, 300)
        self.assertFalse(late["light"])

from unittest import TestCase

from omq import Fault
from omq.blocks import DEFAULTS, arrange, boundary, current, end, granted, ordinary, settings
from support import job

SHORT = dict(blocks=dict(exclusive_minutes=1, shared_minutes=2))


def turn(phase, since):
    return dict(phase=phase, since=since)


class Blocks(TestCase):
    def test_both_durations_are_whole_minutes_up_to_one_day(self):
        self.assertEqual(DEFAULTS, dict(exclusive_minutes=15, shared_minutes=20))
        self.assertEqual(settings(dict(exclusive_minutes=1, shared_minutes=1440)), dict(exclusive_minutes=1, shared_minutes=1440))
        for value in (None, {}, dict(exclusive_minutes=15), dict(DEFAULTS, extra=1), dict(DEFAULTS, shared_minutes=0),
                      dict(DEFAULTS, shared_minutes=1441), dict(DEFAULTS, exclusive_minutes=True),
                      dict(DEFAULTS, exclusive_minutes=1.5), dict(DEFAULTS, exclusive_minutes="7")):
            with self.assertRaises(Fault):
                settings(value)

    def test_manual_work_and_children_never_take_a_turn(self):
        self.assertTrue(ordinary(job(1, exclusive=True)))
        self.assertFalse(ordinary(job(1, manual=True, exclusive=True)))
        self.assertFalse(ordinary(job(2, parent=1)))
        block = turn("shared", 100)
        for other in (job(3, manual=True, exclusive=True), job(3, parent=1, exclusive=True)):
            self.assertIs(granted(block, SHORT, other, [], [], 500), block)

    def test_an_empty_queue_resets_and_a_running_exclusive_job_owns_the_first_block(self):
        stored = dict(SHORT, block=turn("shared", 100))
        self.assertIsNone(current(stored, [], []))
        self.assertEqual(current(stored, [], [job(1)]), turn("shared", 100))
        running = [job(1, state="running", since=40, exclusive=True), job(2, state="running", since=30)]
        self.assertEqual(current(SHORT, running, []), turn("exclusive", 40))
        self.assertIsNone(current(SHORT, [job(3, state="running", manual=True, exclusive=True)], []))
        self.assertEqual(end(turn("exclusive", 100), SHORT), 160)
        self.assertEqual(end(turn("shared", 100), {}), 1300)
        self.assertEqual(boundary(turn("shared", 100), SHORT, 219), [220])
        self.assertEqual(boundary(turn("shared", 100), SHORT, 220), [])
        self.assertEqual(boundary(None, SHORT, 0), [])

    def test_exclusive_work_keeps_the_turn_only_while_its_estimate_fits(self):
        quiet, share = job(2, exclusive=True, estimate_seconds=20), job(3)
        for phase, now, first in (("exclusive", 140, 2), ("exclusive", 141, 3), ("shared", 219, 3), ("shared", 220, 2)):
            ready = [quiet, share]
            preferred = arrange(ready, turn(phase, 100), SHORT, now)
            self.assertEqual((ready[0]["ticket"], preferred), (first, first == 2))
        unknown = [dict(quiet, estimate_seconds=None), share]
        self.assertFalse(arrange(unknown, turn("exclusive", 100), SHORT, 100))
        self.assertIsNone(arrange([quiet, share], None, SHORT, 100))
        # Without an ordinary job on both sides there is nothing to alternate.
        for ready in ([share, job(4, manual=True, exclusive=True)], [quiet, job(4, parent=1)]):
            self.assertIsNone(arrange(ready, turn("exclusive", 100), SHORT, 100))
        manual = job(5, manual=True, exclusive=True)
        child = job(6, parent=1)
        ready = [child, manual, share, quiet]
        arrange(ready, turn("exclusive", 100), SHORT, 100)
        self.assertEqual([j["ticket"] for j in ready], [6, 5, 2, 3])

    def test_the_first_grants_open_and_hand_over_blocks(self):
        quiet, share = job(2, exclusive=True), job(3)
        opened = granted(None, SHORT, quiet, [], [], 100)
        self.assertEqual(opened, turn("exclusive", 100))
        self.assertIs(granted(opened, SHORT, dict(quiet, ticket=4), [], [], 500), opened)
        self.assertEqual(granted(turn("shared", 50), SHORT, quiet, [], [], 100), turn("exclusive", 100))
        self.assertEqual(granted(opened, SHORT, share, [], [quiet], 120), turn("shared", 120))
        self.assertEqual(granted(opened, SHORT, share, [], [share], 160), turn("shared", 160))
        self.assertIsNone(granted(opened, SHORT, share, [], [share, dict(quiet, manual=True)], 159))
        self.assertIs(granted(opened, SHORT, share, [job(9, state="running")], [quiet], 120), opened)
        self.assertIsNone(granted(None, SHORT, share, [], [quiet], 120))
        shared = turn("shared", 100)
        self.assertIs(granted(shared, SHORT, share, [], [quiet], 500), shared)

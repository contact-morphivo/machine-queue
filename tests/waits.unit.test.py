import threading
from unittest import TestCase
from unittest.mock import Mock

from omq.waits import HOLD_LIMIT, HOLD_SECONDS, Waits

LIMIT = 10


class Held(TestCase):
    def holder(self, waits, ready, probe=None):
        """A thread holding a read. `asked` is set once it has checked its condition and registered."""
        result = {}
        asked = threading.Event()

        def check():
            answer = ready()
            asked.set()
            return answer

        thread = threading.Thread(target=lambda: result.update(held=waits.hold(check, LIMIT, probe)))
        thread.start()
        self.addCleanup(thread.join, LIMIT)
        self.assertTrue(asked.wait(LIMIT))
        return thread, result

    def test_a_ready_read_returns_at_once_and_the_bound_answers_without_holding(self):
        waits = Waits()
        ready = Mock(return_value=True)
        self.assertTrue(waits.hold(ready, HOLD_SECONDS))
        ready.assert_called_once()
        self.assertEqual((waits.held, waits.probes), (0, {}))
        self.assertGreater(HOLD_LIMIT, 0)
        full = Waits(limit=0)
        self.assertFalse(full.hold(ready, HOLD_SECONDS))
        ready.assert_called_once()

    def test_the_deadline_ends_a_hold_without_any_change(self):
        clock = Mock(side_effect=[0, 5])
        waits = Waits(clock=clock)
        ready = Mock(return_value=False)
        self.assertTrue(waits.hold(ready, 1))
        ready.assert_called_once()

    def test_a_change_between_the_check_and_the_wait_is_never_missed(self):
        waits = Waits()
        answers = iter([False, True])

        def ready():
            # A commit lands after this check but before the holder sleeps.
            waits.publish(1)
            return next(answers)

        self.assertTrue(waits.hold(ready, LIMIT))
        self.assertEqual(waits.generation, 1)

    def test_a_new_event_wakes_every_holder_and_an_unchanged_sequence_wakes_none(self):
        waits = Waits()
        flag = threading.Event()
        checks = []

        def ready():
            checks.append(1)
            return flag.is_set()

        first, result = self.holder(waits, ready)
        second, other = self.holder(waits, ready)
        waits.publish(None)
        self.assertEqual(waits.generation, 0)
        flag.set()
        waits.publish(7)
        waits.publish(7)
        first.join(LIMIT)
        second.join(LIMIT)
        self.assertEqual((result, other), ({"held": True}, {"held": True}))
        self.assertEqual((waits.generation, len(checks), waits.held), (1, 4, 0))

    def test_a_grown_log_wakes_only_through_the_service_tick(self):
        waits = Waits()
        size = [3]
        thread, result = self.holder(waits, lambda: size[0] > 3, lambda: size[0])
        waits.tick()
        self.assertEqual(waits.generation, 0)
        size[0] = 5
        waits.tick()
        thread.join(LIMIT)
        self.assertEqual((result, waits.probes, waits.generation), ({"held": True}, {}, 1))

    def test_shutdown_releases_holders_and_refuses_new_ones(self):
        waits = Waits()
        thread, result = self.holder(waits, Mock(return_value=False))
        waits.close()
        thread.join(LIMIT)
        self.assertEqual(result, {"held": True})
        self.assertFalse(waits.hold(Mock(return_value=False), LIMIT))

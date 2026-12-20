from unittest import TestCase

from omq import Fault
from omq.uncertainty import DEFAULTS, interval, validate, settings, record


class Estimates(TestCase):
    def test_explicit_margins_replace_the_floor_and_round_up_once(self):
        self.assertEqual(interval(120, "30%"), dict(uncertainty="30%", uncertainty_seconds=36,
                                                 estimate_min_seconds=84, estimate_max_seconds=156))
        self.assertEqual(interval(8, "1%")["estimate_max_seconds"], 9)
        self.assertEqual(interval(8, "0s")["estimate_min_seconds"], 8)
        self.assertEqual(interval(8, "40s")["estimate_min_seconds"], 0)
        self.assertEqual(interval(8, None)["estimate_max_seconds"], 38)
        self.assertEqual(interval(151, None)["uncertainty_seconds"], 31)
        self.assertIsNone(interval(None, None)["estimate_max_seconds"])
        self.assertEqual(interval(8, None, dict(percent=5, minimum_seconds=2))["uncertainty_seconds"], 2)

    def test_invalid_units_and_non_integer_settings_do_not_reach_the_store(self):
        for value in (True, 5, " 1s", "-2%", "101%", "10", "0.5s", "000s", "1000000000s", "2s\n"):
            with self.assertRaises(Fault):
                validate(10, value)
        with self.assertRaises(Fault):
            validate(None, "2s")
        for value in (None, {}, dict(DEFAULTS, x=1), dict(DEFAULTS, percent=101), dict(DEFAULTS, minimum_seconds=False)):
            with self.assertRaises(Fault):
                settings(value)
        self.assertEqual(settings(DEFAULTS), DEFAULTS)
        self.assertEqual(validate(1, "100%"), "100%")
        self.assertIsNone(validate(None, None))

    def test_compare_each_recorded_interval_to_the_final_attempt(self):
        item = dict(initial_seconds=120, initial_uncertainty_seconds=36, estimate_seconds=135,
                    uncertainty="10s", started_at=50, attempt_since=100)
        for seconds, original, latest in ((84, True, False), (156, True, False), (157, False, False),
                                          (125, True, True), (145, True, True), (83, False, False)):
            result = record(item, 100 + seconds, DEFAULTS)
            self.assertEqual((result["within_initial_estimate"], result["within_estimate"],
                              result["attempt_runtime_seconds"]), (original, latest, seconds))
        old = record(dict(started_at=100, estimate_seconds=20, initial_seconds=20), 125, DEFAULTS)
        self.assertIsNone(old["within_initial_estimate"])
        self.assertTrue(old["within_estimate"])
        self.assertIsNone(record(dict(estimate_seconds=8), 100, DEFAULTS)["within_estimate"])
        self.assertIsNone(record(dict(estimate_seconds=None, started_at=98), 100, DEFAULTS)["within_estimate"])

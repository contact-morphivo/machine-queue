from unittest import TestCase
from omq import Fault
from omq.history import suggest, comparable
from support import actor, host, job


class History(TestCase):
    def setUp(self):
        _, self.config = host(self)
        self.old = [job(n, outcome="succeeded", attempt=1, policy_version=1, runtime_seconds=n*10,
                        profile="build", size=2) for n in range(1, 4)]
        self.args = dict(project="local", type="job", profile="build", size=2)

    def test_comparable_only(self):
        other = self.old[0]
        self.assertTrue(comparable(other, other))
        rows = [*self.old]
        for miss in [dict(cores=2), dict(policy_version=2), dict(attempt=2), dict(outcome="failed"),
                     dict(project_id="other"), dict(size=1), dict(runtime_seconds=0), dict(exclusive=True),
                     dict(profile="other"), dict(competing_pids=[4]), dict(parent=1)]:
            row = dict(other, **miss)
            self.assertFalse(comparable(row, other))
            rows.append(row)
        result = suggest(self.config, actor(), self.args, rows)
        self.assertEqual((result["seconds"], result["low"], result["high"], result["count"]), (20, 10, 30, 3))
        self.assertEqual(result["per_unit"], 10)
        self.assertEqual(result["source"], "history")
        self.assertEqual(result["tickets"], [1, 2, 3])
        self.assertIsNone(suggest(self.config, actor(), self.args, self.old[:2])["seconds"])

    def test_normalize_only_on_explicit_request(self):
        body = dict(self.args, size=6, scale=True)
        self.assertEqual(suggest(self.config, actor(), body, self.old)["seconds"], 60)
        self.assertIsNone(suggest(self.config, actor(), dict(body, scale=False), self.old)["seconds"])
        for bad in [dict(project="x"), dict(type="other"), dict(size=0), dict(scale=True, size=None),
                    dict(scale=1), dict(profile=""), dict(argv=["x"])]:
            with self.assertRaises(Fault):
                suggest(self.config, actor("agent"), dict(self.args, **bad), self.old)
        plain = [dict(row, size=None) for row in self.old]
        self.assertEqual(suggest(self.config, actor(), {"profile":"build"}, plain)["seconds"], 20)
        self.assertIsNone(suggest(self.config, actor(), {"profile":"build"}, plain)["per_unit"])

    def test_sidebar_receives_same_advice_as_agent_without_rewriting_estimates(self):
        from omq.history import annotate
        waiting = job(20, profile="build", policy_version=1, size=2, estimate_seconds=55)
        changed = dict(waiting, cores=2)
        blank = job(21)
        annotate([waiting, changed, blank], self.old)
        self.assertEqual(waiting["history_seconds"], suggest(self.config, actor(), self.args, self.old)["seconds"])
        self.assertEqual(waiting["history_samples"], len(self.old))
        self.assertEqual(waiting["estimate_seconds"], 55)
        self.assertNotIn("history_seconds", changed)
        self.assertNotIn("history_seconds", blank)

    def test_activity_counts_tickets_by_outcome_and_measures_original_estimate_accuracy(self):
        from omq.history import activity, HOUR, DAY
        now = DAY * 2
        def ended(ago, ran=20, plan=20, outcome="succeeded", wait=8, attempt=1):
            return dict(outcome=outcome, ended_at=now-ago, runtime_seconds=ran, initial_seconds=plan,
                        estimate_seconds=ran, wait_seconds=wait, attempt=attempt)
        summary = activity([
            ended(0, ran=30, attempt=3), ended(HOUR-1, ran=16), ended(HOUR, ran=22),
            ended(DAY-1, plan=None, wait=170), ended(1, outcome="failed"),
            ended(2, outcome="cancelled"), ended(3, outcome="unconfirmed")], now)
        self.assertEqual(summary["succeeded"], 4)
        self.assertEqual((summary["failed"], summary["cancelled"], summary["unconfirmed"]), (1, 1, 1))
        self.assertEqual(len(summary["hourly"]), 24)
        self.assertEqual(summary["hourly"][-2:], [1, 2])
        self.assertEqual(summary["hourly"][0], 1)
        self.assertEqual(sum(summary["hourly"]), summary["succeeded"])
        self.assertEqual(summary["samples"], 3)
        self.assertEqual(summary["median_error_percent"], 20)
        self.assertEqual(summary["within"], 2)
        self.assertEqual(summary["slower"], 2)
        self.assertEqual(summary["median_wait_seconds"], 8)
        self.assertEqual(summary["retried"], 1)
        self.assertEqual(summary["sampled_at"], now)

    def test_empty_activity_and_failed_attempts_never_report_zero_error_as_a_success(self):
        from omq.history import activity
        for items in ([], [dict(outcome="failed", ended_at=100)]):
            summary = activity(items, 100)
            self.assertEqual(summary["samples"], 0)
            self.assertEqual(summary["succeeded"], 0)
            self.assertIsNone(summary["median_error_percent"])
            self.assertIsNone(summary["median_wait_seconds"])

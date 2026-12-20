from concurrent.futures import Future
import sqlite3
from unittest import TestCase
from unittest.mock import Mock, patch

from omq import digest
from omq.alerts import Alerts, due, warning
from support import actor, job, request, service


def running(**changes):
    return dict(job(8, state="running", attempt=1, attempt_since=100), **changes)


class Deadline(TestCase):
    def test_on_time_late_and_unestimated_are_distinct(self):
        item = running()
        for state in ("waiting", "granted", "fencing", "uncertain", "cancelled"):
            self.assertFalse(warning(dict(item, state=state), 200))
        self.assertFalse(warning(item, 129))
        self.assertFalse(warning(item, 160))
        self.assertEqual(warning(item, 161), dict(timing_alert="overdue", overdue_seconds=1))
        self.assertFalse(warning(running(uncertainty="30%"), 139))
        self.assertEqual(warning(running(uncertainty="30%"), 140)["overdue_seconds"], 1)
        self.assertEqual(warning(running(estimate_seconds=None), 120), dict(timing_alert="unestimated"))

    def test_only_one_per_deadline_or_ten_minutes_since_last_delivery(self):
        self.assertFalse(due(running(), 129, 10))
        self.assertTrue(due(running(), 161, 10))
        notice = dict(at=130, delivery="sent")
        self.assertFalse(due(running(runtime_notice=notice), 800, 10))
        item = running(estimate_seconds=None)
        self.assertFalse(due(item, 699, 10))
        self.assertTrue(due(item, 700, 10))
        item.update(runtime_notice=dict(at=700, delivery="local"))
        self.assertFalse(due(item, 1299, 10))
        self.assertTrue(due(item, 1300, 10))
        self.assertTrue(due(item, 820, 2))

    def test_clear_and_retry_have_their_own_reference_times(self):
        item = running(estimate_seconds=None, estimate_at=400)
        self.assertFalse(due(item, 459, 1))
        self.assertTrue(due(item, 460, 1))
        failed = running(runtime_notice=dict(at=140, delivery="retry"))
        self.assertFalse(due(failed, 161, 3))
        self.assertTrue(due(failed, 170, 3))


class Delivery(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.clock = self.engine.clock()
        self.store = self.engine.store
        self.submit = Mock(return_value=Future())
        self.send = Mock(return_value="sent")
        self.monitor = Alerts(self.engine, self.submit, self.send)
        self.engine.mutate(actor(), "submit", request(estimate=3, dispatch="ctx_w", description="Check delivery."))
        self.engine.step()
        task = self.engine.launch.call_args[0][0]
        self.engine.signal(1, digest(task["token"]), "start", dict(generation=1, pid=44, born=101))
        self.clock.advance(34)

    def test_concurrent_ticks_claim_once_and_handoff_cannot_edit_the_process(self):
        self.monitor.poll()
        self.monitor.poll()
        self.clock.advance(1)
        self.monitor.poll()
        self.submit.assert_called_once()
        run, *args = self.submit.call_args[0]
        run(*args)
        self.submit.return_value.set_result(None)
        self.clock.advance(1)
        self.monitor.poll()
        self.submit.assert_called_once()
        row = self.store.get(1)
        self.assertEqual((row["state"], row["runtime_notice"]["delivery"]), ("running", "sent"))
        self.assertEqual(self.store.events(0)[-1]["kind"], "runtime_alert")
        self.engine.stop.assert_not_called()

    def test_cancellation_between_scheduling_and_delivery_is_honored(self):
        self.monitor.poll()
        run, *args = self.submit.call_args[0]
        self.engine.mutate(actor(), "cancel", dict(revision=self.store.get(1)["version"], reason="obsolete"), 1)
        run(*args)
        self.send.assert_not_called()
        self.assertNotIn("runtime_notice", self.store.get(1))

    def test_missing_estimate_retries_respect_a_longer_interval_since_last_success(self):
        self.engine.mutate(actor(), "estimate", dict(estimate_seconds=None, revision=self.store.get(1)["version"]), 1)
        self.send.side_effect = ("sent", "retry", "sent")
        for expected in [1, 2]:
            self.clock.advance(600)
            self.submit.return_value = Future()
            self.monitor.poll()
            run, *args = self.submit.call_args[0]
            run(*args)
            self.submit.return_value.set_result(None)
            self.assertEqual(self.send.call_count, expected)
        self.engine.mutate(actor(), "reminder", dict(reminder_minutes=15, revision=1))
        self.clock.advance(299)
        self.monitor.poll()
        self.assertEqual(self.submit.call_count, 2)
        self.clock.advance(1)
        self.monitor.poll()
        self.assertEqual(self.submit.call_count, 3)

    def test_reestimate_during_resolution_cannot_publish_or_commit_the_old_deadline(self):
        def changed(machine, row, elapsed, current):
            self.assertFalse(self.store.db.in_transaction)
            self.assertTrue(current())
            self.engine.mutate(actor(), "estimate", dict(estimate_seconds=100, revision=row["version"]), 1)
            self.assertFalse(current())
            return "retry"
        self.send.side_effect = changed
        self.monitor.poll()
        run, *args = self.submit.call_args[0]
        run(*args)
        self.send.assert_called_once()
        self.assertNotIn("runtime_notice", self.store.get(1))

    def test_transient_store_failure_does_not_consume_a_notification(self):
        self.monitor.poll()
        run, *args = self.submit.call_args[0]
        with patch.object(self.store, "get", side_effect=sqlite3.OperationalError()), patch("omq.alerts.sys.stderr"):
            run(*args)
        self.send.assert_not_called()
        self.assertNotIn("runtime_notice", self.store.get(1))

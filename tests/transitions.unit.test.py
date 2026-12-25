from unittest import TestCase
from omq import digest
from omq import Fault, LEASE_SECONDS, EXIT_FAILURE
from omq.store import Store
from omq.transitions import (reserve, signal, fence, oversized, cancel, complete, lost, conflict, dependency_failed,
                             reconcile, reap, prior)
from omq.leases import receipt, grant
from omq.config import private_write
from omq.light import MEMORY_LIMIT_GB, OVERSIZED
from omq.runner import artifacts, receipt_file
from support import host, job, clock


class Transitions(TestCase):
    def setUp(self):
        self.home, config = host(self)
        self.store = Store(self.home)
        self.addCleanup(self.store.close)
        self.now = clock()
        self.item = job(1)
        self.store.insert(self.item, "k", "d", {"argv": ["work"]})
        self.task = reserve(self.store, self.item, self.now, self.home, config["machine"])

    def send(self, action, generation=1, **body):
        return signal(self.store, 1, digest(self.task["token"]), action, dict(generation=generation, **body), self.now)

    def start(self):
        self.assertEqual(self.send("start", pid=42, born=3.0), "run")
        return self.store.get(1)

    def test_only_running_work_at_the_light_memory_limit_is_stopped(self):
        waiting = job(2, light=True)
        oversized(self.store, waiting, MEMORY_LIMIT_GB, 100)
        self.assertEqual(waiting["state"], "waiting")
        item = self.start()
        oversized(self.store, item, MEMORY_LIMIT_GB - 1, 100)
        self.assertEqual(item["state"], "running")
        oversized(self.store, item, MEMORY_LIMIT_GB, 100)
        self.assertEqual((item["state"], item["stop_reason"], item["light_stopped"]), ("fencing", "memory", OVERSIZED))

    def test_start_then_renew_then_release_once(self):
        self.assertEqual(self.task["payload"]["argv"], ["work"])
        with self.assertRaises(Fault):
            self.send("heartbeat", serial=1)
        for born in [None, -1, "wrong", False]:
            with self.assertRaises(Fault):
                self.send("start", pid=42, born=born)
        item = self.start()
        self.assertEqual((item["pid"], item["since"]), (42, 100))
        with self.assertRaises(Fault):
            self.start()
        self.now.advance(2)
        self.assertEqual(self.send("heartbeat", serial=1), "run")
        with self.assertRaises(Fault):
            self.send("heartbeat", serial=1)
        with self.assertRaises(Fault):
            self.send("heartbeat", generation=2, serial=2)
        with self.assertRaises(Fault):
            self.send("release", receipt={})
        self.assertEqual(self.send("release", receipt=receipt(self.task["token"], 1, 0)), "stop")
        self.assertEqual(self.store.get(1)["state"], "succeeded")
        self.assertEqual(self.store.attempts(1)[0]["exit_code"], 0)
        self.assertIsNone(self.store.lease(1))
        with self.assertRaises(Fault):
            self.send("release", receipt=receipt(self.task["token"], 1, 0))

    def test_cancel_tree_then_reap_holds_while_alive_or_unknown(self):
        item = self.start()
        self.store.insert(job(2, parent=1), "c", "c", {})
        cancel(self.store, item, "operator", self.now.now)
        self.assertEqual(self.store.get(2)["outcome"], "cancelled")
        self.assertEqual(self.send("heartbeat", serial=1), "stop")
        self.assertEqual(self.store.get(1)["state"], "fencing")
        self.assertTrue(reap(self.store, item, [42], self.now))
        self.assertFalse(reap(self.store, item, None, self.now))
        self.assertEqual(self.store.get(1)["state"], "uncertain")
        self.assertIsNotNone(self.store.lease(1))
        self.assertFalse(reap(self.store, item, None, self.now))
        self.assertFalse(reap(self.store, item, [], self.now))
        self.assertIsNotNone(self.store.lease(1))
        self.now.advance(LEASE_SECONDS)
        self.assertFalse(reap(self.store, item, [], self.now))
        self.assertEqual(self.store.get(1)["outcome"], "cancelled")

    def test_expiry_never_resurrects_or_succeeds(self):
        item = self.start()
        self.assertFalse(lost(self.store, item, self.now))
        self.now.advance(LEASE_SECONDS)
        with self.assertRaises(Fault):
            self.send("heartbeat", serial=1)
        self.assertTrue(lost(self.store, item, self.now))
        self.assertFalse(reap(self.store, item, [], self.now))
        self.assertEqual(self.store.get(1)["state"], "unconfirmed")
        self.assertTrue(dependency_failed(self.store, job(2, depends=[1])))
        self.assertFalse(dependency_failed(self.store, job(3)))

    def test_recover_after_offline_result_and_ignore_corruption(self):
        item = self.start()
        self.assertFalse(reconcile(self.store, item, self.now, self.home))
        artifacts(self.home).mkdir()
        path = receipt_file(self.home, 1, 1)
        path.write_text("invalid")
        self.assertFalse(reconcile(self.store, item, self.now, self.home))
        private_write(path, receipt("wrong", 1, 0))
        self.assertFalse(reconcile(self.store, item, self.now, self.home))
        private_write(path, receipt(self.task["token"], 1, 7))
        self.assertTrue(reconcile(self.store, item, self.now, self.home))
        self.assertEqual(self.store.get(1)["exit_code"], 7)
        self.assertIsNone(self.store.payload(1))

    def test_contaminated_attempt_retries_once_keeps_original_start_and_exhaustion(self):
        item = self.start()
        conflict(self.store, item, [123], self.now.now)
        self.assertNotIn("retry_state", item)
        item.update(measurement=True, attempt_limit=2)
        for other in [[], [123], [123]]:
            conflict(self.store, item, other, self.now.now)
        self.assertEqual(item["retry_state"], "contaminated")
        self.assertEqual(prior(item)["competing_pids"], [123])
        self.assertEqual(sum(r["kind"] == "contaminated" for r in self.store.events(0)), 1)
        self.now.advance(2)
        complete(self.store, item, 0, self.now.now)
        self.assertEqual(self.store.get(1)["state"], "waiting")
        self.assertIsNone(self.store.lease(1))
        self.task = reserve(self.store, item, self.now, self.home, "host")
        self.send("start", generation=2, pid=44, born=4)
        second = self.store.get(1)
        self.assertEqual(second["started_at"], 100)
        self.assertEqual(second["attempt_since"], 102)
        self.assertEqual(second["retry_state"], "running")
        self.assertNotIn("competing_pids", second)
        conflict(self.store, second, [456], self.now.now)
        complete(self.store, second, 0, self.now.now)
        last = self.store.get(1)
        self.assertEqual((last["state"], last["retry_state"], last["exit_code"]), ("failed", "exhausted", EXIT_FAILURE))
        self.assertEqual([a["attempt"] for a in self.store.attempts(1)], [1, 2])
        self.assertEqual([a["competing_pids"] for a in self.store.attempts(1)], [[123], [456]])
        self.assertEqual([a["granted_at"] for a in self.store.attempts(1)], [100, 102])

    def test_preemption_needs_confirmed_exit_and_later_explicit_cancel_wins(self):
        item = self.start()
        fence(self.store, item, "preempt", self.now.now)
        fence(self.store, item, "preempt", self.now.now)
        complete(self.store, item, -9, self.now.now)
        self.assertEqual(item["state"], "waiting")
        _, lease = grant(item, self.now)
        self.store.put_lease(1, lease)
        fence(self.store, item, "preempt", self.now.now)
        cancel(self.store, item, "operator", self.now.now)
        complete(self.store, item, 0, self.now.now)
        self.assertEqual(item["state"], "cancelled")

    def test_invalid_start_and_abort_before_launch(self):
        self.now.advance(LEASE_SECONDS)
        with self.assertRaises(Fault):
            self.start()
        complete(self.store, self.item, EXIT_FAILURE, self.now.now)
        self.assertEqual(self.store.get(1)["state"], "failed")

    def test_parent_never_releases_before_spawned_child(self):
        self.start()
        self.store.insert(job(2, parent=1, state="running", attempt=1), "child", "c", {})
        self.send("release", receipt=receipt(self.task["token"], 1, 0))
        self.assertEqual(self.store.get(1)["state"], "fencing")
        self.assertEqual(self.store.get(2)["stop_reason"], "cancel")
        self.assertFalse(reap(self.store, self.store.get(1), [], self.now))
        self.assertIsNotNone(self.store.lease(1))
        complete(self.store, self.store.get(2), -9, 100)
        self.assertFalse(reap(self.store, self.store.get(1), [], self.now))
        self.assertEqual(self.store.get(1)["state"], "unconfirmed")

    def test_ack_after_daemon_outage_records_loss_not_false_success(self):
        self.start()
        self.send("release",receipt=receipt(self.task["token"],1,0,103,"lease_lost"))
        self.assertEqual(self.store.get(1)["outcome"],"unconfirmed")

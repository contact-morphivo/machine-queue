from unittest import TestCase
from omq import CONFLICT, FORBIDDEN, Fault
from omq.operations import edit, configure, submit, inventory, watch, GRACE_SECONDS
from omq.policy import fingerprint
from omq.store import Store
from omq.leases import grant, scope
from support import actor, host, clock, parent_proof, request


class Operations(TestCase):
    def setUp(self):
        self.home, self.config = host(self)
        self.store = Store(self.home)
        self.addCleanup(self.store.close)
        self.now = clock()
        self.owner = actor()

    def add(self, key="x", **options):
        return submit(self.store, self.config, self.owner, request(key=key, **options), self.now)

    def update(self, op, payload, principal=None):
        return edit(self.store, principal or self.owner, 1, op, payload, self.now.now)

    def test_end_manual_is_bound_to_the_current_attempt_and_never_grants_generic_cancel(self):
        row = self.add()
        row.update(state="running", pid=42, since=1_800_000_000)
        self.store.save(row, "started", 99)
        values = dict(revision=row["version"], pid=42, since=row["since"])
        panel = actor("panel")
        with self.assertRaises(Fault) as wrong_job:
            self.update("end-manual", values, panel)
        self.assertEqual(wrong_job.exception.status, CONFLICT)
        row["manual"] = True
        self.store.save(row, "manual", 100)
        values["revision"] = row["version"]
        for bad in [dict(pid=44), dict(since=100), dict(revision=1), dict(reason="override"), dict(pid=False),
                    dict(since=float(row["since"])), dict(since=0)]:
            with self.assertRaises(Fault):
                self.update("end-manual", dict(values, **bad), panel)
        with self.assertRaises(Fault) as forbidden:
            self.update("cancel", {"revision": row["version"]}, panel)
        self.assertEqual(forbidden.exception.status, FORBIDDEN)
        result = self.update("end-manual", values, panel)
        self.assertEqual((result["state"], result["cancelled_by"]), ("fencing", "panel"))
        self.assertIn("manual", result["cancel_reason"])

    def test_a_ticket_stored_before_reasons_were_required_keeps_its_exclusive_access(self):
        old = request(key="old", exclusive=True)
        with self.assertRaisesRegex(Fault, "exclusive_reason"):
            submit(self.store, self.config, self.owner, old, self.now)
        self.assertFalse(self.store.active())
        row = dict(self.add("other"), exclusive=True)
        del row["ticket"], row["id"], row["version"]
        self.store.insert(row, "old", fingerprint(old), {})
        replay = submit(self.store, self.config, self.owner, old, self.now)
        self.assertEqual((replay["ticket"], replay["exclusive"]), (2, True))
        self.assertNotIn("exclusive_reason", replay)

    def test_submit_with_drain_dependencies_and_key_conflicts(self):
        first = self.add()
        self.assertEqual(self.add(), first)
        with self.assertRaises(Fault):
            self.add(name="another")
        with self.assertRaises(Fault):
            self.add("y", depends=[2])
        self.assertEqual(self.add("y", depends=[1])["ticket"], 2)
        configure(self.store, self.owner, "draining", {"draining": True, "revision": 1}, 102)
        with self.assertRaises(Fault):
            self.add("z")
        self.assertEqual(self.add(), first)
        with self.assertRaises(Fault):
            self.add("x", key2="no")

    def test_a_request_over_the_queue_limit_is_refused_with_the_limit(self):
        first = self.add(cores=8)
        configure(self.store, self.owner, "headroom", dict(headroom=dict(cpu_percent=25, ram_gb=4), revision=1), 100)
        with self.assertRaisesRegex(Fault, "Needs 7 CPU threads. Queue limit 6"):
            self.add("wide", cores=7)
        with self.assertRaisesRegex(Fault, "Needs 13 GB RAM. Queue limit 12"):
            self.add("large", mem_gb=13)
        self.assertEqual(self.add("fits", cores=6, mem_gb=12)["ticket"], 2)
        self.assertEqual(self.add(cores=8), first)
        configure(self.store, self.owner, "headroom", dict(headroom=dict(cpu_percent=100, ram_gb=0), revision=2), 100)
        self.assertTrue(self.add("light", light=True, estimate=30)["light"])

    def test_estimate_retains_override_until_explicit_reset_and_freezes_both_intervals(self):
        with self.assertRaises(Fault):
            self.add(uncertainty="20s")
        row = self.add(estimate=120, uncertainty="30%")
        self.assertEqual(row["initial_uncertainty_seconds"], 36)
        with self.assertRaises(Fault):
            self.update("estimate", dict(estimate_seconds=None, revision=1, uncertainty="3s"))
        updated = self.update("estimate", dict(estimate_seconds=180, revision=1))
        self.assertEqual(updated["uncertainty"], "30%")
        reset = self.update("estimate", dict(estimate_seconds=180, revision=2, uncertainty=None))
        self.assertIsNone(reset["uncertainty"])
        reset.update(started_at=100, attempt_since=110, attempt=2)
        self.store.finish(reset, "succeeded", 0, 250)
        result = self.store.history()[0]
        self.assertTrue(result["within_initial_estimate"])
        self.assertFalse(result["within_estimate"])
        self.assertEqual(result["attempt_runtime_seconds"], 140)
        self.assertEqual(self.store.activity(250)["interval_hits"], 1)
        self.assertEqual(self.store.activity(250)["interval_samples"], 1)

    def test_estimate_priority_conditional_and_scope(self):
        self.add(estimate=40)
        with self.assertRaises(Fault) as stale:
            self.update("priority", dict(priority=2, revision=3))
        self.assertEqual(stale.exception.status, CONFLICT)
        with self.assertRaises(Fault):
            self.update("priority", dict(priority=2, previous=-3, revision=1))
        first = self.update("priority", dict(priority=2, previous=0, revision=1), actor("panel"))
        self.assertEqual(first["version"], 2)
        changed = self.update("estimate", dict(estimate_seconds=20, revision=2, source="history"))
        self.assertEqual((changed["initial_seconds"], changed["estimate_seconds"]), (40, 20))
        self.assertEqual(changed["estimate_source"], "history")
        with self.assertRaisesRegex(Fault, "estimate"):
            self.update("estimate", dict(estimate_seconds=None, revision=3), actor("orchestrator"))
        cleared = self.update("estimate", dict(estimate_seconds=None, revision=3))
        self.assertIsNone(cleared["estimate_seconds"])
        with self.assertRaises(Fault):
            self.update("estimate", dict(revision=4))
        with self.assertRaises(Fault) as denied:
            self.update("estimate", dict(estimate_seconds=10, revision=4), actor("agent"))
        self.assertEqual(denied.exception.status, FORBIDDEN)
        self.assertEqual(self.store.events(1)[0]["actor"], "panel")
        self.assertEqual(self.update("cancel", dict(revision=4))["state"], "cancelled")
        with self.assertRaises(Fault):
            self.update("priority", dict(priority=3, revision=5))

    def test_operator_settings_are_audited_and_serialized(self):
        def change(op, value, revision=1, principal="owner"):
            return configure(self.store, actor(principal), op, {op: value, "revision": revision}, 102)
        for key, value in [("mode", "fast"), ("paused", 1), ("headroom", {"ram_gb": 1}),
                           ("headroom", {"ram_gb": 0, "cpu_percent": 101})]:
            with self.assertRaises(Fault):
                change(key, value)
        with self.assertRaises(Fault):
            change("headroom", dict(ram_gb=2, cpu_percent=10), principal="orchestrator")
        self.assertEqual(change("mode", "shortest", principal="orchestrator")["revision"], 2)
        with self.assertRaises(Fault):
            change("mode", "throughput")
        change("headroom", dict(ram_gb=2, cpu_percent=25), 2, "panel")
        change("paused", True, 3)
        events = self.store.events(0)
        self.assertEqual(events[0]["detail"], dict(old="priority", new="shortest"))
        self.assertEqual(events[-1]["at"], 102)
        for value in (dict(exclusive_minutes=0, shared_minutes=20), dict(exclusive_minutes=15)):
            with self.assertRaises(Fault):
                change("blocks", value, 4, "panel")
        with self.assertRaises(Fault):
            change("blocks", dict(exclusive_minutes=5, shared_minutes=10), 4, "orchestrator")
        stale = dict(blocks=dict(exclusive_minutes=5, shared_minutes=10), revision=4, previous=dict(exclusive_minutes=1))
        with self.assertRaises(Fault) as conflict:
            configure(self.store, actor("panel"), "blocks", stale, 102)
        self.assertEqual(conflict.exception.status, CONFLICT)
        state = configure(self.store, actor("panel"), "blocks", dict(stale, previous=dict(exclusive_minutes=15, shared_minutes=20)), 103)
        self.assertEqual((state["blocks"], state["blocks_author"], state["blocks_at"], state["revision"]),
                         (dict(exclusive_minutes=5, shared_minutes=10), "panel", 103, 5))

    def test_nested_borrow_and_reject_detached_child(self):
        root = self.add()
        token, lease = grant(root, self.now)
        root.update(state="running", pid=42, born=101.2)
        self.store.save(root, "started", 100)
        self.store.put_lease(1, lease)
        link = dict(ticket=1, generation=1)
        body = request("child", client_pid=99, parent=link)
        with self.assertRaises(Fault):
            self.add("wrong", parent=link, detached=True)
        # A plain scope in the body is no longer a field, and no proof is no grant.
        for refused, proof in [(dict(body, parent=dict(link, handle=scope(token))), parent_proof(scope(token))),
                               (body, None)]:
            with self.assertRaises(Fault):
                submit(self.store, self.config, self.owner, refused, self.now, related=lambda *a: True, parent=proof)
        child = submit(self.store, self.config, self.owner, body, self.now, related=lambda *a: True,
                       parent=parent_proof(scope(token)))
        self.assertEqual(child["parent"], 1)
        with self.assertRaises(Fault):
            self.add("bad", parent=None)

    def test_confirm_review_once_do_not_admit_on_dismiss_or_cancel(self):
        self.add(review={"question": "Inspect?", "impact": "Next task waits"})
        with self.assertRaises(Fault):
            self.update("review", dict(answer="dismiss", revision=1, question_revision=1))
        with self.assertRaises(Fault):
            self.update("review", dict(answer="continue", revision=1, question_revision=2))
        answered = self.update("review", dict(answer="continue", revision=1, question_revision=1))
        self.assertEqual(answered["review"]["state"], "resolved")
        with self.assertRaises(Fault):
            self.update("review", dict(answer="continue", revision=2, question_revision=1))

    def test_progress_matches_attempt_and_never_decreases(self):
        first = self.add()
        progress = dict(revision=1, done=1, total=3, stage="one", generation=1)
        with self.assertRaises(Fault):
            self.update("progress", progress)
        first.update(state="running", attempt=1)
        self.store.save(first, "started", 100)
        result = self.update("progress", dict(progress, revision=2))
        self.assertEqual(result["progress"], dict(done=1, total=3, stage="one"))
        for bad in [dict(done=0), dict(total=0), dict(generation=2)]:
            with self.assertRaises(Fault):
                self.update("progress", dict(progress, revision=3, **bad))
        with self.assertRaises(Fault):
            self.update("priority", dict(revision=3, priority=1))
        self.assertEqual(self.update("progress", dict(revision=3, done=2, total=3, generation=1))
                         ["progress"]["done"], 2)

    def test_monitor_only_bound_dispatch_and_do_not_infer_completion(self):
        self.add(dispatch="ctx_X", description="Observe worker activity.", estimate=30)
        self.add("y")
        inventory(self.store, actor("panel"), {"active": ["ctx_X"], "ended": []}, 102)
        watch(self.store, self.store.get(1), 103)
        self.assertFalse(self.store.get(1)["orphan"])
        self.assertNotIn("orphan", self.store.get(2))
        inventory(self.store, actor("panel"), {"active": [], "ended": []}, 104)
        inventory(self.store, actor("panel"), {"active": [], "ended": []}, 105)
        self.assertTrue(self.store.get(1)["owner_unconfirmed"])
        for at in (105, 105 + GRACE_SECONDS, 110 + GRACE_SECONDS):
            watch(self.store, self.store.get(1), at)
        self.assertEqual(sum(r["kind"] == "orphan" for r in self.store.events(0)), 1)
        self.assertEqual(self.store.get(1)["state"], "waiting")
        inventory(self.store, actor("orchestrator"), {"active": ["ctx_X"], "ended": []}, 999)
        self.assertFalse(self.store.get(1)["orphan"])
        inventory(self.store, actor("orchestrator"), {"active": [], "ended": ["ctx_X"]}, 1000)
        self.assertTrue(self.store.get(1)["orphan"])
        with self.assertRaises(Fault):
            inventory(self.store, actor("panel"), {"active": ["a"], "ended": ["a"]}, 1001)
        with self.assertRaises(Fault):
            inventory(self.store, actor("agent"), {"active": [], "ended": []}, 1002)

    def test_owner_presence_does_not_invalidate_editor_revisions(self):
        item = self.add(dispatch="ctx_X", description="Monitor the assigned worker.", estimate=60)
        self.assertTrue(item["owner_unconfirmed"])
        data = {"active":["ctx_X"],"ended":[]}
        inventory(self.store,actor("panel"),data,101)
        version = self.store.get(1)["version"]
        inventory(self.store,actor("panel"),data,132)
        self.assertEqual(self.store.get(1)["version"],version)
        self.assertEqual(self.store.get(1)["owner_seen"],132)
        watch(self.store,self.store.get(1),132+GRACE_SECONDS)
        self.assertTrue(self.store.get(1)["orphan"])
        self.assertEqual(sum(r["kind"]=="owner_seen" for r in self.store.events(0)),1)
        self.add("early", dispatch="ctx_other", description="Check early submissions.", estimate=60)
        watch(self.store,self.store.get(2),100+GRACE_SECONDS)
        self.assertTrue(self.store.get(2)["orphan"])

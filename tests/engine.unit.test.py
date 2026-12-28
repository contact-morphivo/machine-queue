from concurrent.futures import ThreadPoolExecutor
from unittest import TestCase
from unittest.mock import Mock, patch
from omq import digest
from omq import EXIT_FAILURE, Fault, GIB, LEASE_SECONDS, forecast
from omq.leases import receipt, scope
from omq.light import LIGHT_SECONDS, MEMORY_LIMIT_GB, OVERSIZED
from omq.operations import submit
from support import actor, parent_proof, request, service


class Tests(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.store = self.engine.store
        self.now = self.engine.clock()

    def change(self, command, body, ticket=None):
        return self.engine.mutate(actor(), command, body, ticket)

    def start(self):
        self.engine.step()
        task = self.engine.launch.call_args[0][0]
        self.engine.signal(task["ticket"], digest(task["token"]), "start", dict(generation=1, pid=42, born=101))
        return task

    def test_active_memory_is_counted_once_and_the_credit_ends_when_the_tree_disappears(self):
        self.change("submit", request(mem_gb=4))
        self.start()
        proc = Mock(pid=42)
        proc.memory_full_info.return_value.uss = 6 * GIB
        self.engine.members.return_value = [proc]
        self.engine.observe.return_value["free_ram_gb"] = 6
        self.engine.step()
        self.assertEqual(self.engine.snapshot()["status"]["available"], 10)
        self.engine.members.return_value = None
        self.engine.step()
        self.assertEqual(self.engine.snapshot()["status"]["available"], 6)

    def test_inherited_grant_does_not_add_a_second_memory_credit(self):
        self.change("submit", request(cores=2, mem_gb=4))
        token = self.start()["token"]
        link = dict(ticket=1, generation=1)
        with self.store.tx():
            submit(self.store, self.engine.config, actor(), request("child", client_pid=99, mem_gb=2, parent=link),
                   self.now, related=lambda *a: True, parent=parent_proof(scope(token)))
        proc = Mock(pid=42)
        proc.memory_full_info.return_value.uss = 2 * GIB
        self.engine.members.return_value = [proc]
        self.engine.step()
        self.assertEqual(self.store.get(2)["state"], "granted")
        self.engine.step()
        self.assertEqual(self.engine.snapshot()["status"]["committed_ram_gb"], 2)

    def test_journal_before_spawn_then_release(self):
        self.change("submit", request(cores=6, estimate=100, dispatch="ctx_one", description="Run the checks."))
        self.change("submit", request("other", cores=4, depends=[1], estimate=20))
        self.change("inventory", dict(active=["ctx_one"], ended=[]))
        self.change("mode", dict(revision=1, mode="shortest"))
        with self.assertRaises(Fault):
            self.change("unknown", {})
        def outside_transaction(task):
            self.assertFalse(self.store.db.in_transaction)
            self.assertEqual(self.store.get(1)["state"], "granted")
            return Mock(poll=Mock(return_value=0))
        self.engine.launch.side_effect = outside_transaction
        task = self.start()
        self.engine.launch.side_effect = None
        self.engine.members.return_value = [Mock(pid=42)]
        self.engine.step()
        self.assertEqual(self.engine.observe.call_args[0][1], {42})
        snapshot = self.engine.snapshot()
        self.assertEqual(snapshot["status"]["mode"], "shortest")
        self.assertEqual(snapshot["jobs"]["waiting"][0]["estimated_start"], 200)
        self.assertNotIn(task["token"], str(snapshot))
        self.assertEqual(self.engine.launch.call_count, 1)
        self.engine.signal(1, digest(task["token"]), "release", dict(generation=1, receipt=receipt(task["token"], 1, 0)))
        self.engine.step()
        self.assertEqual(self.engine.launch.call_count, 2)
        self.assertEqual(self.engine.snapshot()["history"][0]["outcome"], "succeeded")

    def test_failed_spawn_and_blocked_dependents_never_launch(self):
        self.change("submit", request())
        self.change("submit", request("second", depends=[1]))
        self.engine.launch.side_effect = OSError("no supervisor")
        self.engine.step()
        self.assertEqual(self.store.get(1)["exit_code"], EXIT_FAILURE)
        self.engine.step()
        self.assertEqual(self.store.get(2)["outcome"], "cancelled")
        self.assertFalse(self.store.active())
        self.engine.launch.assert_called_once()

    def test_fence_live_job_before_granting_again_even_if_inspection_fails(self):
        self.change("submit", request(exclusive_reason="Holds the whole machine."))
        self.change("submit", request("second"))
        self.start()
        self.now.advance(LEASE_SECONDS)
        self.engine.members.return_value = None
        self.engine.step()
        self.assertEqual(self.store.get(1)["state"], "uncertain")
        proc = Mock(pid=42)
        self.engine.members.return_value = [proc]
        self.engine.step()
        self.engine.stop.assert_called_once_with([proc])
        self.assertEqual(self.store.get(2)["state"], "waiting")
        self.engine.members.return_value = []
        self.engine.step()
        self.assertEqual(self.store.get(1)["state"], "unconfirmed")
        self.assertEqual(self.store.get(2)["state"], "granted")

    def test_boot_change_cannot_kill_a_reused_pid(self):
        self.change("submit", request())
        self.start()
        self.now.boot = "two"
        self.engine.members.return_value = [Mock(pid=42)]
        self.engine.step()
        self.engine.stop.assert_not_called()
        self.assertEqual(self.store.get(1)["state"], "uncertain")
        self.assertIsNotNone(self.store.lease(1))
        self.engine.members.return_value = []
        self.engine.step()
        self.assertEqual(self.store.get(1)["outcome"], "unconfirmed")

    def test_manual_hold_and_opt_in_preemption(self):
        self.engine.config["projects"]["local"]["types"]["build"] = dict(restartable=True)
        self.change("submit", request(type="build"))
        self.start()
        self.engine.observe.return_value["human_active"] = True
        self.engine.step()
        self.assertEqual(self.store.get(1)["stop_reason"], "preempt")
        self.assertEqual(self.engine.snapshot()["status"]["pause_reason"], "Human activity")
        self.change("cancel", {"revision": self.store.get(1)["version"]}, 1)
        self.now.advance(LEASE_SECONDS)
        self.engine.step()
        self.assertEqual(self.store.get(1)["state"], "cancelled")

    def test_cancel_before_start_prevents_grant(self):
        self.change("submit", request())
        self.engine.step()
        task = self.engine.launch.call_args[0][0]
        self.change("cancel", {"revision": 2}, 1)
        with self.assertRaises(Fault):
            self.engine.signal(1, digest(task["token"]), "start", dict(generation=1, pid=42, born=101))
        self.engine.step()
        self.assertEqual(self.store.get(1)["state"], "cancelled")

    def test_receipt_recovery_checks_all_dependencies_before_admission(self):
        from omq.runner import artifacts, receipt_file
        from omq.config import private_write
        self.change("submit",request())
        self.change("submit",request("second",depends=[1]))
        self.change("submit",request("third",depends=[2]))
        task = self.start()
        self.engine.config["long_exclusive_seconds"] = 60
        artifacts(self.engine.home).mkdir()
        private_write(receipt_file(self.engine.home,1,1),receipt(task["token"],1,7,100))
        self.engine.step()
        self.assertEqual(self.store.get(1)["outcome"], "failed")
        self.assertEqual(self.store.get(2)["outcome"], "cancelled")
        self.assertEqual(self.store.get(3)["outcome"], "cancelled")
        self.engine.launch.assert_called_once()
        self.assertFalse(self.store.active())

    def test_unavailable_supervisor_after_request_is_no_reason_to_replay(self):
        self.change("submit",request())
        def abort(task):
            self.change("cancel", {"revision":2},1)
            raise OSError("pipe broke after cancel")
        self.engine.launch.side_effect = abort
        self.engine.step()
        self.engine.step()
        self.assertEqual(self.store.get(1)["outcome"],"cancelled")
        self.engine.launch.assert_called_once()

    def test_expired_logs_never_delete_history_or_an_active_job_artifact(self):
        from omq.runner import artifacts, files, receipt_file
        from omq.api import Api
        from unittest.mock import patch
        self.engine.config["keep_logs"] = 1
        artifacts(self.engine.home).mkdir()
        for ticket in (1,2,3):
            self.change("submit",request(str(ticket)))
            task = self.start()
            files(self.engine.home,ticket,1).write_bytes(b"output")
            if ticket < 3:
                self.engine.signal(ticket,digest(task["token"]),"release",dict(generation=1,receipt=receipt(task["token"],1,0)))
                receipt_file(self.engine.home,ticket,1).write_text("{}")
        self.engine.step()
        self.assertFalse(files(self.engine.home,1,1).exists())
        self.assertFalse(receipt_file(self.engine.home,1,1).exists())
        self.assertTrue(files(self.engine.home,2,1).exists())
        self.assertTrue(files(self.engine.home,3,1).exists())
        self.assertEqual(len(self.store.history()),2)
        with self.assertRaises(Fault) as gone:
            Api(self.engine,"s").read(actor(),"/v1/jobs/1/logs",{})
        self.assertEqual(gone.exception.status,410)
        self.engine.config["keep_logs"] = 0
        with patch("omq.runner.discard",side_effect=PermissionError()):
            self.engine.step()
            self.assertTrue(files(self.engine.home,2,1).exists())
        self.engine.step()
        self.assertFalse(files(self.engine.home,2,1).exists())

    def test_still_busy_windows_job_blocks_reassignment_after_root_exits(self):
        from unittest.mock import patch
        self.change("submit",request(exclusive_reason="Holds the whole machine."))
        self.change("submit",request("next"))
        self.start()
        self.now.advance(LEASE_SECONDS)
        with patch("omq.engine.windows_busy",side_effect=[True,False]):
            self.engine.step()
            self.assertEqual(self.store.get(1)["state"],"uncertain")
            self.assertEqual(self.store.get(2)["state"],"waiting")
            self.engine.step()
            self.assertEqual(self.store.get(1)["state"],"unconfirmed")
            self.assertEqual(self.store.get(2)["state"],"granted")

    def test_agent_and_snapshot_share_clean_first_attempt_durations(self):
        for i in range(1, 4):
            self.change("submit", request(str(i), profile="unit"))
            task = self.start()
            self.now.advance(2*i)
            self.engine.signal(i, digest(task["token"]), "release", dict(generation=1, receipt=receipt(task["token"],1,0)))
        self.change("submit", request("new", profile="unit"))
        state = self.engine.snapshot()
        self.assertEqual(state["jobs"]["waiting"][0]["history_seconds"], 4)
        self.assertEqual(state["status"]["activity"]["succeeded"], 3)
        self.assertNotIn("history_seconds", self.store.get(4))
        self.assertIsNone(state["forecast"]["forecast_seconds"])

    def test_light_work_runs_beside_exclusive_work_until_it_outlasts_its_limit(self):
        reason = "Times the whole machine."
        self.change("submit", request("measure", exclusive_reason=reason, mem_gb=4))
        self.start()
        self.change("submit", request("light", light=True, estimate=60, mem_gb=2))
        self.change("submit", request("next", exclusive_reason=reason))
        self.engine.step()
        task = self.engine.launch.call_args[0][0]
        self.assertEqual((task["ticket"], task["light"]), (2, True))
        self.engine.signal(2, digest(task["token"]), "start", dict(generation=1, pid=43, born=102))
        proc = Mock(pid=43)
        proc.memory_full_info.return_value.uss = 2 * GIB
        self.engine.members.return_value = [proc]
        self.engine.step()
        snapshot = self.engine.snapshot()
        light, measure = (next(j for j in snapshot["jobs"]["running"] if j["ticket"] == n) for n in (2, 1))
        self.assertEqual((light["overlapped"], measure["light_overlap"], measure["exclusive_reason"]), ([1], [2], reason))
        self.assertEqual(snapshot["status"]["committed_ram_gb"], 2)
        with self.store.tx(), self.assertRaisesRegex(Fault, "Light work cannot start queued children"):
            submit(self.store, self.engine.config, actor(), request("child", client_pid=99, parent=dict(ticket=2, generation=1)),
                   self.now, related=lambda *a: True, parent=parent_proof(scope(task["token"]), ticket=2))
        self.engine.members.return_value = []
        self.engine.signal(1, digest(self.engine.launch.call_args_list[0][0][0]["token"]), "release",
                           dict(generation=1, receipt=receipt(self.engine.launch.call_args_list[0][0][0]["token"], 1, 0)))
        with self.store.tx():
            row = self.store.get(2)
            row["attempt_since"] -= LIGHT_SECONDS
            self.store.refresh(row)
        self.engine.members.return_value = [proc]
        self.engine.step()
        self.assertTrue(self.store.get(2)["light_converted"])
        self.assertEqual(self.store.get(3)["state"], "waiting")
        self.assertEqual(self.store.get(1)["light_overlap"], [2])
        declined = self.change("submit", request("big", light=True, cores=8, estimate=60))
        self.assertFalse(declined["light"])
        self.assertIn("cores", declined["light_declined"])

    def test_light_work_is_stopped_once_it_holds_far_more_memory_than_it_may_declare(self):
        self.change("submit", request("light", light=True, estimate=60))
        task = self.start()
        proc = Mock(pid=42)
        self.engine.members.return_value = [proc]
        proc.memory_full_info.return_value.uss = MEMORY_LIMIT_GB * GIB - 1
        self.engine.step()
        self.assertEqual(self.store.get(1)["state"], "running")
        proc.memory_full_info.return_value.uss += 1
        self.engine.step()
        self.assertEqual((self.store.get(1)["state"], self.store.get(1)["stop_reason"]), ("fencing", "memory"))
        self.engine.members.return_value = []
        self.engine.signal(1, digest(task["token"]), "release", dict(generation=1, receipt=receipt(task["token"], 1, 0)))
        row = self.store.get(1)
        self.assertEqual((row["outcome"], row["exit_code"], row["light_stopped"]), ("failed", EXIT_FAILURE, OVERSIZED))

    def test_light_work_turned_ordinary_keeps_running_past_the_light_memory_limit(self):
        self.change("submit", request("light", light=True, estimate=60))
        self.start()
        with self.store.tx():
            self.store.refresh(dict(self.store.get(1), light_converted=True))
        proc = Mock(pid=42)
        proc.memory_full_info.return_value.uss = 2 * MEMORY_LIMIT_GB * GIB
        self.engine.members.return_value = [proc]
        self.engine.step()
        self.assertEqual(self.store.get(1)["state"], "running")

    def test_a_ticket_deferred_by_a_full_light_limit_starts_light_once_the_slot_frees(self):
        with patch("omq.light.LIGHT_LIMIT", 1):
            self.change("submit", request("first", light=True, estimate=60))
            task = self.start()
            second = self.change("submit", request("second", light=True, estimate=60, priority=4))
            self.assertTrue(second["light_deferred"])
            self.engine.signal(1, digest(task["token"]), "release", dict(generation=1, receipt=receipt(task["token"], 1, 0)))
            self.engine.step()
        task = self.engine.launch.call_args[0][0]
        self.assertEqual((task["ticket"], task["light"]), (2, True))
        row = self.store.get(2)
        self.assertEqual((row["light"], row["queued"], row["priority"]), (True, second["queued"], 4))

    def test_held_reads_wake_once_per_committed_event_and_never_on_a_quiet_step(self):
        waits = self.engine.waits
        self.engine.step()
        quiet = waits.generation
        self.engine.step()
        self.assertEqual(waits.generation, quiet)
        self.change("submit", request())
        self.assertEqual((waits.published, waits.generation), (self.store.sequence(), quiet + 1))
        task = self.start()
        woken = waits.generation
        self.engine.signal(1, digest(task["token"]), "heartbeat", dict(generation=1, serial=1))
        self.assertEqual(waits.generation, woken)
        with self.assertRaises(Fault):
            self.change("unknown", {})
        self.assertEqual(waits.generation, woken)

    def free(self):
        """Whether another client could take the store right now."""
        def take():
            taken = self.store.lock.acquire(timeout=1)
            if taken:
                self.store.lock.release()
            return taken
        with ThreadPoolExecutor(1) as other:
            return other.submit(take).result()

    def test_no_client_waits_for_the_store_while_processes_are_inspected(self):
        self.change("submit", request(mem_gb=1))
        self.start()
        proc = Mock(pid=42)
        seen = []
        proc.memory_full_info.side_effect = lambda: seen.append(self.free()) or Mock(uss=GIB)
        self.engine.members.side_effect = lambda pid, born: seen.append(self.free()) or [proc]
        sample = self.engine.observe.return_value
        self.engine.observe.side_effect = lambda config, owned: seen.append(self.free()) or sample
        self.engine.step()
        self.assertEqual(seen, [True] * 3)
        self.assertEqual(self.engine.snapshot()["status"]["committed_ram_gb"], 1)

    def test_a_command_that_starts_during_the_inspection_is_never_a_foreign_process(self):
        self.engine.config["projects"]["local"]["types"]["bench"] = dict(access="exclusive", measurement=True)
        self.change("submit", request(type="bench"))
        self.engine.step()
        task = self.engine.launch.call_args[0][0]
        self.engine.members.side_effect = lambda pid, born: [Mock(pid=pid)] if pid else []
        sample = self.engine.observe.return_value

        def observe(config, owned):
            if not owned:
                self.engine.signal(1, digest(task["token"]), "start", dict(generation=1, pid=42, born=101))
            return dict(sample, competing_pids=[] if 42 in owned else [42])
        self.engine.observe.side_effect = observe
        self.engine.step()
        self.assertEqual(self.store.get(1)["state"], "running")
        self.assertNotIn("retry_state", self.store.get(1))
        self.assertEqual(self.engine.sample["competing_pids"], [])

    def test_commands_that_keep_starting_are_inspected_a_last_time_while_none_can_start(self):
        for name in ("first", "second"):
            self.change("submit", request(name))
        self.engine.step()
        tasks = [call[0][0] for call in self.engine.launch.call_args_list]
        self.engine.members.side_effect = lambda pid, born: [Mock(pid=pid)] if pid else []
        sample, looks = self.engine.observe.return_value, []

        def observe(config, owned):
            looks.append((len(owned), self.free()))
            if len(looks) <= len(tasks):
                task = tasks[len(looks) - 1]
                start = dict(generation=1, pid=40 + len(looks), born=101)
                self.engine.signal(task["ticket"], digest(task["token"]), "start", start)
            return sample
        self.engine.observe.side_effect = observe
        self.engine.step()
        self.assertEqual(looks, [(0, True), (1, True), (2, False)])
        self.assertEqual([self.store.get(n)["state"] for n in (1, 2)], ["running"] * 2)

    def test_readers_that_ask_together_share_one_view_until_something_changes(self):
        self.change("submit", request())
        with patch("omq.engine.forecast.view", wraps=forecast.view) as compute:
            with ThreadPoolExecutor(8) as readers:
                views = list(readers.map(lambda _: self.engine.snapshot(), range(24)))
            self.assertEqual(compute.call_count, 1)
            views[0]["status"]["instance"] = "changed by one reader"
            views[0]["forecast"]["long_exclusive"] = None
            self.assertNotIn("instance", self.engine.snapshot()["status"])
            self.assertIsNotNone(self.engine.snapshot()["forecast"]["long_exclusive"])
            self.change("submit", request("second"))
            self.assertEqual(len(self.engine.snapshot()["jobs"]["waiting"]), 2)
            self.now.advance(1)
            self.assertEqual(self.engine.snapshot()["status"]["sampled_at"], self.now.now)
            self.assertEqual(compute.call_count, 3)

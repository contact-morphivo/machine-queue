"""The forecast and real grants consume the same project policy and host budget."""
from unittest import TestCase
from unittest.mock import Mock

from omq import digest
from omq import GIB
from omq.admission import PROTECT_AFTER
from omq.leases import receipt
from support import actor, request, service


class Allocation(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.operator = actor()
        self.engine.config["projects"]["second"] = {
            "version": 3, "types": {"job": {"access": "exclusive", "measurement": True}}}

    def add(self, key, **values):
        self.engine.mutate(self.operator, "submit", request(key, **values))

    def mode(self, name):
        revision = self.engine.store.settings()["revision"]
        self.engine.mutate(self.operator, "mode", {"revision": revision, "mode": name})

    def test_used_memory_is_not_deducted_again_while_unused_reservations_and_user_ram_stay_protected(self):
        self.engine.mutate(self.operator, "headroom", {
            "headroom": {"cpu_percent": 0, "ram_gb": 2}, "revision": 1})
        self.add("large", cores=4, mem_gb=8, estimate=100)
        self.engine.step()
        token = self.engine.launch.call_args[0][0]["token"]
        self.engine.signal(1, digest(token), "start", dict(generation=1, pid=42, born=101))
        proc = Mock(pid=42)
        proc.memory_full_info.return_value.uss = 6 * GIB
        self.engine.members.return_value = [proc]
        self.engine.observe.return_value["free_ram_gb"] = 9
        self.add("fits", cores=2, mem_gb=5, estimate=10)
        self.add("waits", cores=2, mem_gb=6, estimate=10)
        self.engine.step()
        self.assertEqual(self.engine.store.get(2)["state"], "granted")
        self.assertEqual(self.engine.store.get(3)["state"], "waiting")
        state = self.engine.snapshot()
        self.assertEqual(state["jobs"]["waiting"][0]["estimated_start"], self.engine.clock().now + 100)
        self.assertEqual(state["status"]["free_ram_gb"], 9)

    def test_project_type_and_replanning_do_not_rename_or_reorder_a_running_grant(self):
        self.add("small", estimate=10, cores=1)
        self.add("full", estimate=35, cores=8, mem_gb=12, gpu_slots=2)
        self.add("urgent", estimate=90, project="second", priority=9)
        self.assertEqual(self.engine.snapshot()["projected"], [[3], [1], [2]])
        self.mode("shortest")
        self.assertEqual(self.engine.snapshot()["projected"], [[1], [2], [3]])
        self.mode("throughput")
        chosen = self.engine.snapshot()["projected"][0]
        self.assertEqual(chosen, [2])
        self.engine.step()
        self.mode("priority")
        state = self.engine.snapshot()
        self.assertEqual([j["ticket"] for j in state["jobs"]["running"]], chosen)
        self.assertEqual(state["projected"], [[3], [1]])
        self.assertEqual(state["forecast"]["forecast_seconds"], 135)
        self.assertEqual(self.engine.store.get(3)["policy_version"], 3)
        self.assertTrue(self.engine.store.get(3)["measurement"])
        self.assertFalse(self.engine.store.get(1)["exclusive"])

    def test_aged_unestimated_exclusive_reserves_the_next_slot_across_projects(self):
        self.mode("shortest")
        self.add("old", project="second")
        self.engine.clock().advance(PROTECT_AFTER)
        self.add("quick", estimate=1, priority=9)
        self.engine.step()
        self.assertEqual(self.engine.store.get(1)["state"], "granted")
        self.assertEqual(self.engine.store.get(2)["state"], "waiting")
        self.assertIsNone(self.engine.snapshot()["forecast"]["forecast_seconds"])

    def test_no_zero_memory_backfill_below_user_ram_floor(self):
        self.engine.mutate(self.operator, "headroom", {
            "headroom": {"cpu_percent": 25, "ram_gb": 6}, "revision": 1})
        self.engine.observe.return_value["free_ram_gb"] = 5
        self.add("job", estimate=15)
        self.engine.step()
        self.engine.launch.assert_not_called()
        self.assertIsNone(self.engine.snapshot()["forecast"]["forecast_seconds"])
        self.engine.observe.return_value["free_ram_gb"] = 7
        self.engine.step()
        self.engine.launch.assert_called_once()
        self.assertEqual(self.engine.snapshot()["status"]["queue_cores"], 6)

    def test_a_job_that_no_longer_fits_after_a_change_of_limits_lets_the_rest_start(self):
        self.add("measure", project="second", cores=8, estimate=60)
        self.add("build", estimate=30)
        self.engine.mutate(self.operator, "headroom", {
            "headroom": {"cpu_percent": 25, "ram_gb": 0}, "revision": 1})
        self.engine.step()
        self.assertEqual([self.engine.store.get(n)["state"] for n in (1, 2)], ["waiting", "granted"])
        waiting = self.engine.snapshot()["jobs"]["waiting"]
        self.assertEqual([j["why"] for j in waiting], ["Needs 8 CPU threads. Queue limit 6"])

    def finish(self, ticket):
        token = self.engine.launch.call_args[0][0]["token"]
        self.engine.signal(ticket, digest(token), "start", dict(generation=1, pid=40 + ticket, born=101))
        self.engine.signal(ticket, digest(token), "release", dict(generation=1, receipt=receipt(token, 1, 0)))

    def test_work_blocks_persist_across_grants_without_a_settings_revision_and_reset_on_an_empty_queue(self):
        clock, store = self.engine.clock(), self.engine.store
        self.engine.mutate(self.operator, "blocks", {
            "blocks": {"exclusive_minutes": 1, "shared_minutes": 2}, "revision": 1})
        self.add("measure", project="second", estimate=60)
        self.add("again", project="second", estimate=60)
        self.add("build", estimate=30)
        self.engine.step()
        self.assertEqual(store.settings()["block"], dict(phase="exclusive", since=100))
        self.assertEqual(store.settings()["revision"], 2)
        status = self.engine.snapshot()["status"]
        self.assertEqual((status["blocks"], status["block"]), (dict(exclusive_minutes=1, shared_minutes=2),
                                                               dict(phase="exclusive", since=100)))
        self.assertEqual(status["blocks_author"], "owner")
        with store.tx():
            store.put_block(dict(phase="exclusive", since=clock.now - 20), clock.now)
        self.finish(1)
        self.engine.step()
        # The second measurement would end after the first block, so the waiting build goes first.
        self.assertEqual(store.get(3)["state"], "granted")
        self.assertEqual(store.settings()["block"], dict(phase="shared", since=100))
        changes = [e for e in store.events(0) if e["kind"] == "block"]
        self.assertEqual((changes[-1]["actor"], changes[-1]["detail"]), ("daemon", dict(new=dict(phase="shared", since=100))))
        self.finish(3)
        self.engine.step()
        self.assertEqual(store.get(2)["state"], "granted")
        self.assertEqual(store.settings()["block"], dict(phase="exclusive", since=100))
        self.finish(2)
        self.engine.step()
        self.assertIsNone(store.settings()["block"])
        self.assertIsNone(self.engine.snapshot()["status"]["block"])
        self.assertEqual(store.settings()["revision"], 2)

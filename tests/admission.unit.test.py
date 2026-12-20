from unittest import TestCase
from omq import MODES
from omq.admission import choose, budget, cost, fits, rank, plan, limit, priority_bonus
from support import job

CAP = {"cores": 8, "mem_gb": 16, "gpu_slots": 2}


def policy(mode="priority", **values):
    return {"mode": mode, "budget": (8, 16, 2, 1), **values}


class Scheduler(TestCase):
    def test_strict_priority_skips_aging_but_keeps_ties_and_mandatory_constraints(self):
        long_wait = job(1, queued=0, priority=0)
        new = job(2, queued=5000, priority=1)
        self.assertEqual(choose([], [long_wait, new], policy(), 5000).ticket, 1)
        strict = policy("strict")
        self.assertEqual(priority_bonus(long_wait, "strict", 5000), 0)
        self.assertEqual(priority_bonus(long_wait, "priority", 299), 0)
        self.assertEqual(priority_bonus(long_wait, "priority", 300), 1)
        self.assertEqual(choose([], [long_wait, new], strict, 5000).ticket, 2)
        self.assertEqual(choose([], [new, dict(long_wait, priority=1)], strict, 5000).ticket, 1)
        self.assertEqual(choose([], [new, dict(long_wait, window=True)], strict, 5000).ticket, 2)
        self.assertEqual(choose([], [new, dict(long_wait, manual=True)], strict, 5000).ticket, 1)
        self.assertEqual(choose([], [long_wait, dict(new, depends=[1])], strict, 5000).ticket, 1)
        self.assertEqual(choose([], [long_wait, dict(new, review={"state": "pending"})], strict, 5000).ticket, 1)
        self.assertIsNone(choose([], [new], policy("strict", paused=True), 5000).ticket)

    def test_priority_aging_shortest_and_filling_multiple_resources(self):
        requests = [job(1, priority=2, estimate_seconds=300), job(2, estimate_seconds=None),
                    job(3, estimate_seconds=15, cores=6, mem_gb=12, gpu_slots=2), job(4, estimate_seconds=2)]
        for mode, ticket in (("priority", 1), ("shortest", 4), ("throughput", 3)):
            self.assertEqual(choose([], requests, policy(mode), 100).ticket, ticket)
        for mode in ("priority", "shortest", "throughput"):
            self.assertEqual(choose([], [job(2, priority=1, queued=800, estimate_seconds=1),
                                         job(1, queued=1, estimate_seconds=None)], policy(mode), 1000).ticket, 1)
        self.assertLess(rank(job(1), "priority", 401, ()), rank(job(2, queued=400), "priority", 401, ()))
        self.assertEqual(choose([], requests[1:2] + requests[3:], policy("shortest"), 101).ticket, 4)
        self.assertEqual(choose([], [job(3), job(2)], policy(), 100).ticket, 2)

    def test_prior_reservation_and_top_level_exclusive_holds(self):
        busy = job(1, state="running", cores=4, gpu_slots=1)
        older = job(2, cores=6, gpu_slots=2, mem_gb=12, queued=1)
        small = job(3, cores=2, mem_gb=4, queued=1001)
        for mode in MODES:
            self.assertEqual(choose([busy], [older, small], policy(mode), 1001).ticket, 3)
            blocked = choose([busy], [older, dict(small, cores=3)], policy(mode), 1001)
            self.assertIsNone(blocked.ticket)
            self.assertEqual(blocked.reasons[3][1], [2])
            self.assertIsNone(choose([dict(busy, exclusive=True)], [small], policy(mode), 1001).ticket)
            self.assertIsNone(choose([busy], [dict(older, exclusive=True), small], policy(mode), 1001).ticket)
        self.assertEqual(choose([busy], [job(5, depends=[1])], policy(), 100).reasons[5][1], [1])
        self.assertIsNone(choose([], [job(6, review={"state": "pending"})], policy(), 100).ticket)
        self.assertEqual(choose([], [job(6, review={"state": "approved"})], policy(), 100).ticket, 6)

    def test_nested_borrowing_human_priority_and_restart_permissions(self):
        parent = job(1, state="running", cores=2, exclusive=True, restartable=True)
        child = job(2, parent=1, cores=2)
        foreground = job(4, manual=True, manual_override=True, exclusive=True, preempts=True)
        self.assertEqual(choose([parent], [job(3), child, foreground], policy(), 100).ticket, 2)
        self.assertIsNone(choose([parent, dict(child, state="running")], [job(5, parent=1)], policy(), 100).ticket)
        self.assertEqual(choose([], [job(9), foreground], policy(paused=True), 100).ticket, 4)
        self.assertEqual(choose([parent], [foreground], policy(), 100).preempt, [1])
        self.assertFalse(choose([dict(parent, restartable=False)], [foreground], policy(), 100).preempt)
        self.assertFalse(choose([parent], [dict(foreground, preempts=False)], policy(), 100).preempt)
        self.assertFalse(choose([parent, dict(child, state="running")], [foreground], policy(), 100).preempt)
        self.assertEqual(choose([parent], [], policy(paused=True), 100).preempt, [1])
        self.assertIsNone(choose([], [job(4)], policy(paused=True), 100).ticket)
        self.assertIsNone(choose([], [job(4, measurement=True)], policy(competing_pids=[5]), 100).ticket)
        self.assertEqual(choose([], [job(4, measurement=True), job(6)], policy(competing_pids=[5]), 100).ticket, 6)

    def test_headroom_and_policy_limits(self):
        cfg = {"capacity": CAP, "reserve_gb": 3, "offscreen_limit": 1}
        state = dict(mode="priority", headroom={"cpu_percent": 26, "ram_gb": 2})
        limits = budget(cfg, state, {"free_ram_gb": 15})
        self.assertEqual(limits["budget"], (5, 13, 2, 1))
        self.assertTrue(fits(cost(job(1, cores=5)), limits["budget"]))
        self.assertEqual(limit([job(1, cores=5)], limits), (0, 12, 2, 1))
        self.assertIsNone(choose([], [job(1, cores=6)], limits, 100).ticket)
        self.assertIsNone(choose([], [job(1, mem_gb=13)], limits, 100).ticket)
        self.assertIsNone(choose([job(1, offscreen=True)], [job(2, offscreen=True)], limits, 100).ticket)
        state["headroom"]["cpu_percent"] = 100
        self.assertIsNone(choose([], [job(1)], budget(cfg, state, {}), 100).ticket)
        active = [job(1, state="running", cores=7)]
        waiting = [job(2, cores=2), job(3), job(4)]
        self.assertEqual(plan(active, waiting, policy(), 100)[0], [3])
        self.assertEqual(plan([], waiting, policy(), 100)[0], [2, 3, 4])
        self.assertEqual(len(waiting), 3)

    def test_multiple_backfills_cannot_collectively_break_a_reservation(self):
        wait = [job(2, cores=6), job(3, cores=2), job(4, cores=1)]
        self.assertEqual(plan([job(1, cores=4)], wait, policy(), 100)[0], [3])
        wait = [job(5, mem_gb=3), job(6, mem_gb=3)]
        self.assertEqual(plan([], wait, policy(available=4), 100)[0], [5])
        config = dict(capacity=dict(cores=8, mem_gb=10, gpu_slots=1))
        limits = budget(config, dict(mode="priority", headroom=dict(cpu_percent=0, ram_gb=2)),
                        dict(free_ram_gb=6, committed_ram_gb=3))
        self.assertEqual(plan([job(1, mem_gb=3)], wait, limits, 100)[0], [5])

    def test_inactive_parent_and_double_charging_are_refused(self):
        child = job(2,parent=1)
        self.assertIsNone(choose([], [child], policy(), 100).ticket)
        self.assertEqual(limit([child],policy()),policy()["budget"])

    def test_a_low_memory_sample_blocks_unpriced_jobs_but_allows_the_user_and_existing_children(self):
        low = policy(ram_floor_gb=8, free_ram_gb=7)
        decision = choose([], [job(1)], low, 100)
        self.assertIsNone(decision.ticket)
        self.assertIn("RAM", decision.reasons[1][0])
        self.assertIsNone(choose([], [job(2, window=True)], low, 100).ticket)
        self.assertIsNone(choose([], [job(2, manual=True)], low, 100).ticket)
        self.assertEqual(choose([], [job(2, manual=True, manual_override=True)], low, 100).ticket, 2)
        self.assertEqual(choose([job(1, state="running")], [job(2, parent=1)], low, 100).ticket, 2)
        self.assertEqual(choose([], [job(1)], policy(ram_floor_gb=8, free_ram_gb=8), 100).ticket, 1)

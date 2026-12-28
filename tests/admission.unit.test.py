import random
from unittest import TestCase
from omq import MODES
from omq.admission import (PROTECTED, choose, budget, cost, declared_end, fits, oversize, rank, plan, limit, priority_bonus,
                           release_gap, simulate)
from support import job

CAP = {"cores": 8, "mem_gb": 16, "gpu_slots": 2}


NOW = 1000
SHORT_BLOCKS = dict(exclusive_minutes=1, shared_minutes=2)


def policy(mode="priority", **values):
    return {"mode": mode, "budget": (8, 16, 2, 1), **values}


def running(ticket, estimate, since=NOW, **values):
    return job(ticket, **dict(dict(state="running", since=since, queued=since, estimate_seconds=estimate), **values))


def waiting(ticket, estimate, **values):
    return job(ticket, estimate_seconds=estimate, **dict(dict(queued=NOW, since=NOW), **values))


def starts(times, *tickets):
    return [times[n][0] - NOW for n in tickets]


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

    def test_work_over_the_limits_says_why_and_holds_nobody_back(self):
        large = waiting(1, 60, cores=9, exclusive=True, priority=9)
        shared = [waiting(n, 60, cores=4) for n in (2, 3, 4)]
        turn = policy(blocks=SHORT_BLOCKS, block=dict(phase="exclusive", since=NOW))
        chosen, decision = plan([], [large, *shared], turn, NOW)
        self.assertEqual(chosen, [2, 3])
        self.assertEqual(decision.reasons[1], ("Needs 9 CPU threads. Queue limit 8", []))
        self.assertEqual(plan([running(5, 30)], [large, shared[0]], turn, NOW)[0], [2])
        self.assertIsNone(oversize(dict(large, manual_override=True), (8, 16, 2, 1)))
        self.assertIsNone(oversize(dict(large, parent=5), (8, 16, 2, 1)))
        self.assertIsNone(oversize(shared[0], (8, 16, 2, 1)))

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

    def test_a_waiter_that_cannot_start_never_holds_the_rest_whatever_the_reason(self):
        # One scheduler decides for every waiter with one size of the machine, so no waiter can be first for the
        # others and refused for itself. Each kind of refusal below lets a lower waiter start.
        low = job(2, cores=1, priority=5)
        held = {
            "larger than the machine after headroom": job(1, cores=7, priority=80),
            "waiting for a human response": job(1, priority=80, review={"state": "pending"}),
            "waiting for an unfinished prerequisite": job(1, priority=80, depends=[9]),
        }
        prerequisite = job(9, state="running", cores=1, since=NOW, estimate_seconds=None)
        limits = budget(dict(capacity=CAP), dict(mode="priority", headroom=dict(cpu_percent=20, ram_gb=0)), {})
        for case, high in held.items():
            with self.subTest(case):
                decision = choose([prerequisite], [high, low], limits, NOW)
                self.assertEqual(decision.ticket, 2)
                self.assertIn(1, decision.reasons)
        # A refusal the low waiter shares keeps the high one first: no thread is free for either.
        full = budget(dict(capacity=CAP), dict(mode="priority", headroom=dict(cpu_percent=100, ram_gb=0)), {})
        self.assertIsNone(choose([], [job(1, cores=1, priority=80), low], full, NOW).ticket)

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


class ReleaseGap(TestCase):
    def test_only_a_known_upper_bound_strictly_inside_the_release_gap_passes_a_waiting_exclusive_job(self):
        active = [running(1, 120, since=NOW - 50, cores=3), running(2, 35, cores=2)]
        quiet = waiting(3, 60, exclusive=True)
        long, unknown = waiting(4, 41, cores=3), waiting(5, None, cores=3)
        self.assertEqual(release_gap(active, [], policy(), NOW), 70)
        for mode in ("priority", "strict"):
            for candidate in (long, unknown, waiting(6, 40), waiting(6, 15, uncertainty="55s")):
                decision = choose(active, [quiet, candidate], policy(mode), NOW)
                self.assertIsNone(decision.ticket)
                self.assertEqual(decision.reasons[candidate["ticket"]], ("Earlier reservation", [3]))
            for candidate in (waiting(6, 39), waiting(6, 15, uncertainty="54s")):
                self.assertEqual(choose(active, [quiet, long, unknown, candidate], policy(mode), NOW).ticket, 6)
                self.assertEqual(choose([], [quiet, candidate], policy(mode), NOW).ticket, 3)
                self.assertIsNone(choose(active[1:], [quiet, candidate], policy(mode), NOW).ticket)
                self.assertIsNone(choose(active, [dict(quiet, manual=True), candidate], policy(mode), NOW).ticket)
                self.assertIsNone(choose(active, [quiet, candidate], policy(mode, backfill=False), NOW).ticket)
                crowded = choose(active, [quiet, dict(candidate, cores=4)], policy(mode), NOW)
                self.assertEqual(crowded.reasons[6][0], "Waiting for available resources")
                # A shorter job ahead of it in the same gap keeps its reservation.
                self.assertEqual(choose(active, [quiet, waiting(4, 5, cores=3), candidate], policy(mode), NOW).ticket, 4)

    def test_a_missing_or_exceeded_estimate_or_unsettled_work_closes_the_gap(self):
        quiet, small = waiting(3, 60, exclusive=True), waiting(6, 1, uncertainty="0s")
        first = running(1, 120, since=NOW - 50)
        for other in (running(2, None), running(2, 5, since=NOW - 5), running(2, 4, since=NOW - 5),
                      running(2, 60, state="fencing"), running(2, 60, state="uncertain")):
            self.assertEqual(release_gap([first, other], [], policy(), NOW), 0)
            self.assertIsNone(choose([first, other], [quiet, small], policy(), NOW).ticket)
        self.assertEqual(release_gap([], [], policy(), NOW), 0)
        self.assertEqual(release_gap([first], [waiting(7, 9, manual=True)], policy(), NOW), 0)
        self.assertEqual(declared_end(running(2, 60, attempt_since=NOW + 5), NOW), NOW + 65)
        self.assertEqual(declared_end(waiting(2, 60), NOW + 9), NOW + 69)
        self.assertEqual(choose([first], [quiet, small], policy(), NOW).ticket, 6)

    def test_a_backfill_that_would_move_any_planned_exclusive_start_waits(self):
        active = [running(1, 200)]
        first = waiting(2, 500, priority=10, exclusive=True, queued=NOW - 300)
        older = waiting(3, 500, exclusive=True, queued=NOW - 210)
        younger = waiting(4, 60, priority=1, exclusive=True, queued=NOW - 120)
        short = waiting(5, 120, priority=-10)
        rows, limits = [first, older, younger, short], policy(blocks=SHORT_BLOCKS)
        decision = choose(active, rows, limits, NOW)
        # Without the waiting shared job the older ticket would win the tie after the first block.
        self.assertEqual(decision.reasons[5], (PROTECTED, [4]))
        times = simulate(active, rows, limits, NOW, declared_end)
        self.assertEqual(starts(times, 2, 5, 4, 3), [200, 700, 820, 880])
        self.assertEqual(times, simulate(active, rows, dict(limits, backfill=False), NOW, declared_end))

    def test_backfill_keeps_every_exclusive_start_and_uses_the_grant_time_for_new_runners(self):
        rows = [waiting(1, 180, cores=6, queued=NOW - 1000), waiting(2, 60, exclusive=True),
                waiting(3, 60, exclusive=True), waiting(4, 300, cores=8), waiting(5, 10), waiting(6, 20)]
        before = simulate([], rows, policy(backfill=False), NOW, declared_end)
        after = simulate([], rows, policy(), NOW, declared_end)
        self.assertEqual(starts(before, 1, 2, 3), starts(after, 1, 2, 3))
        self.assertEqual(starts(after, 1, 2, 3, 5, 6), [0, 180, 240, 0, 0])
        self.assertGreater(before[5][0], NOW)
        self.assertEqual(after[5], (NOW, NOW + 10))

    def test_backfill_never_delays_any_exclusive_start_when_jobs_take_their_estimated_time(self):
        rng = random.Random(83)
        for mode in MODES:
            improved = 0
            for case in range(120):
                active = [running(t, rng.randint(200, 900), cores=2, gpu_slots=1, mem_gb=2,
                                  since=NOW - rng.randrange(100)) for t in range(1, rng.choice([2, 3]))]
                block = rng.choice([None, dict(phase="shared", since=NOW - rng.randrange(240))])
                ages = sorted((rng.randrange(1500) for _ in range(rng.randint(4, 9))), reverse=True)
                rows = [waiting(t, rng.randint(5, 650), exclusive=t == 3 or rng.random() < 0.35,
                                priority=rng.randint(-3, 5), queued=NOW - age, uncertainty=rng.choice(["0s", "5s", "30s"]),
                                cores=rng.randint(1, 8), mem_gb=rng.randint(0, 12), gpu_slots=rng.randrange(3))
                        for t, age in enumerate(ages, 3)]
                rows.append(waiting(len(rows) + 3, 10, priority=-3))
                limits = policy(mode, blocks=SHORT_BLOCKS, block=block)
                before = simulate(active, rows, dict(limits, backfill=False), NOW, declared_end)
                after = simulate(active, rows, limits, NOW, declared_end)
                self.assertEqual(before.keys(), after.keys())
                for row in rows:
                    old, new = before[row["ticket"]][0], after[row["ticket"]][0]
                    if row["exclusive"]:
                        self.assertLessEqual(new, old, (mode, case, row["ticket"]))
                    improved += new < old
            self.assertGreater(improved, 0, mode)


class WorkBlocks(TestCase):
    def test_blocks_group_exclusive_work_then_guarantee_shared_time_without_preemption(self):
        first = waiting(1, 600, priority=10, exclusive=True)
        second = waiting(2, 300, priority=-1, exclusive=True)
        third = waiting(3, 10, priority=-2, exclusive=True)
        shared = [waiting(n, 650, cores=8) for n in (4, 5, 6)]
        times = simulate([], [first, second, third, *shared], policy(), NOW, declared_end)
        self.assertEqual(starts(times, 1, 2, 4, 5, 3, 6), [0, 600, 900, 1550, 2200, 2210])
        # A second ticket that cannot fit what remains of the block yields, even before its end.
        for duration in (301, None):
            longer = dict(second, estimate_seconds=duration, priority=8)
            times = simulate([], [first, longer, shared[0]], policy(), NOW, declared_end)
            self.assertEqual(starts(times, 4), [600])
            if duration:
                self.assertEqual(starts(times, 2), [1250])

    def test_a_block_never_idles_an_uncontested_machine_or_restarts_its_clock(self):
        another, share = waiting(2, 30, exclusive=True), waiting(3, 90)
        elapsed = dict(block=dict(phase="exclusive", since=NOW - 1200))
        fresh = dict(block=dict(phase="exclusive", since=NOW))
        for mode in MODES:
            self.assertEqual(choose([], [another], policy(mode, **elapsed), NOW).block, elapsed["block"])
            decision = choose([], [another, share], policy(mode, **elapsed), NOW)
            self.assertEqual((decision.ticket, decision.block), (3, dict(phase="shared", since=NOW)))
            self.assertEqual(choose([], [another, share], policy(mode, **fresh), NOW).ticket, 2)
            reviewed = dict(another, review=dict(state="pending"))
            self.assertEqual(choose([], [reviewed, share], policy(mode, **fresh), NOW).ticket, 3)
        times = simulate([running(1, 1200, exclusive=True)], [another], policy(), NOW, declared_end)
        self.assertEqual(starts(times, 2), [1200])

    def test_admission_and_forecast_switch_turns_at_the_same_boundary_and_name_the_group(self):
        quiet, share = waiting(2, 20, exclusive=True, mem_gb=10), waiting(3, 60, mem_gb=10)
        for phase, age, winner, reason in (("exclusive", 40, 2, "Exclusive block"), ("exclusive", 41, 3, "Shared block"),
                                           ("shared", 119, 3, "Shared block"), ("shared", 120, 2, "Exclusive block")):
            limits = policy(blocks=SHORT_BLOCKS, block=dict(phase=phase, since=NOW - age))
            self.assertEqual(choose([], [quiet, share], limits, NOW).ticket, winner)
            self.assertEqual(simulate([], [quiet, share], limits, NOW, declared_end)[winner][0], NOW)
            # While memory holds both back, the group that goes first reserves against the other.
            held = choose([], [quiet, share], dict(limits, available=4), NOW)
            self.assertEqual(held.reasons[5 - winner], (reason, [winner]))
        self.assertEqual(choose([], [quiet, share], policy(available=4), NOW).reasons[3], ("Earlier reservation", [2]))

    def test_manual_work_and_running_parents_take_precedence_in_both_turns(self):
        parent = running(1, None, cores=8)
        child = waiting(2, 30, parent=1, cores=8)
        share = waiting(3, 60, priority=100)
        quiet = waiting(4, 30, exclusive=True, priority=100)
        manual = waiting(5, 20, manual=True, exclusive=True, priority=-100)
        for phase in ("shared", "exclusive"):
            block = dict(phase=phase, since=NOW)
            for mode in MODES:
                limits = policy(mode, blocks=SHORT_BLOCKS, block=block)
                decision = choose([], [share, quiet, manual], limits, NOW)
                self.assertEqual((decision.ticket, decision.block), (5, block))
                decision = choose([parent], [manual, quiet, child], limits, NOW)
                self.assertEqual((decision.ticket, decision.block), (2, block))
                times = simulate([], [share, quiet, manual], limits, NOW, declared_end)
                self.assertEqual(times[5], (NOW, NOW + 20))
                self.assertEqual(times[3 if phase == "shared" else 4][0], NOW + 20)


class LightWork(TestCase):
    def test_light_work_starts_at_once_and_nobody_waits_for_it_until_it_turns_ordinary(self):
        light = job(5, light=True, cores=2, priority=-9)
        measure = job(1, state="running", exclusive=True, measurement=True, cores=8)
        full = [job(2, state="running", cores=8, mem_gb=16, gpu_slots=2)]
        for active, limits in (([measure], policy()), (full, policy()), ([], policy(paused=True)),
                               ([], policy(human_active=True, ram_floor_gb=8, free_ram_gb=1))):
            with self.subTest(active=active, limits=limits):
                chosen, decision = plan(active, [job(3, priority=9), light], limits, 100)
                self.assertEqual(chosen[0], 5)
                self.assertNotIn(5, decision.reasons)
        busy = running(5, 60, light=True, cores=8, restartable=True)
        exclusive = waiting(6, 60, exclusive=True, measurement=True)
        self.assertEqual(plan([busy], [exclusive], policy(), NOW)[0], [6])
        self.assertEqual(plan([busy], [waiting(8, 60, cores=8)], policy(), NOW)[0], [8])
        self.assertEqual(plan([busy], [], policy(paused=True), NOW)[1].preempt, [])
        self.assertEqual(simulate([busy], [exclusive], policy(), NOW, declared_end)[6][0], NOW)
        converted = dict(busy, light_converted=True)
        self.assertEqual(plan([converted], [exclusive], policy(), NOW)[0], [])
        self.assertEqual(plan([converted], [], policy(paused=True), NOW)[1].preempt, [5])

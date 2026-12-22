from unittest import TestCase
from omq.admission import budget
from omq.forecast import projection, graph, view, remaining, cycles
from support import job

LIMITS = dict(mode="priority", budget=(8, 16, 2, 1), ram_floor_gb=1, revision=1)


class Projection(TestCase):
    def test_competing_jobs_show_the_host_score_and_forecast_for_the_selected_mode(self):
        first = job(1, queued=100, priority=4, exclusive=True)
        late = job(2, queued=220, priority=0, exclusive=True)
        high = job(3, queued=400, priority=5, exclusive=True)
        rows = [first, late, high]
        for mode, scores, order in (("priority", [14, 9, 14], [[1], [3], [2]]),
                                    ("strict", [4, 0, 5], [[3], [1], [2]])):
            state = view(rows, dict(LIMITS, mode=mode), 3100, [], 1)
            self.assertIn("strict", state["status"]["scheduling_modes"])
            self.assertEqual(state["projected"], order)
            waiting = state["jobs"]["waiting"]
            self.assertEqual([j["effective_priority"] for j in waiting], scores)
            for ticket in waiting:
                self.assertEqual(ticket["priority"] + ticket["priority_bonus"], ticket["effective_priority"])
        self.assertNotIn("priority_bonus", first)
        self.assertNotIn("effective_priority", view(rows, dict(LIMITS, mode="shortest"), 3100, [], 1)["jobs"]["waiting"][0])
        self.assertIn("effective_priority", view([dict(first, window=True)], LIMITS, 3100, [], 1)["jobs"]["waiting"][0])
        self.assertNotIn("effective_priority", view([dict(first, manual=True)], LIMITS, 3100, [], 1)["jobs"]["waiting"][0])

    def test_shared_morning_in_the_overview_includes_headroom_and_a_revised_forecast(self):
        config = dict(capacity=dict(cores=10, mem_gb=24, gpu_slots=1))
        machine = budget(config, dict(mode="priority", revision=1, headroom=dict(cpu_percent=20, ram_gb=4)), {})
        self.assertEqual(machine["budget"][:3], (8, 20, 1))
        start = 9 * 3600
        build = job(41, cores=6, mem_gb=12, estimate_seconds=480, queued=start)
        check = job(42, cores=2, mem_gb=3, estimate_seconds=180, queued=start)
        measure = job(43, exclusive=True, measurement=True, gpu_slots=1, estimate_seconds=360, queued=start)
        first = view([build, check, measure], machine, start, [], 1)
        self.assertEqual(first["projected"], [[41, 42], [43]])
        self.assertEqual(first["forecast"]["forecast_end"], start + 14 * 60)
        at_two = view([dict(build, state="running", since=start), dict(check, state="running", since=start),
                       dict(measure, since=start)], machine, start + 120, [], 2)["forecast"]
        self.assertEqual((at_two["forecast_min_seconds"], at_two["forecast_seconds"], at_two["forecast_max_seconds"]),
                         (9 * 60 + 12, 12 * 60, 14 * 60 + 48))
        active = dict(measure, state="running", since=start + 480, estimate_seconds=600,
                      progress=dict(done=20, total=100))
        revised = view([active], machine, start + 600, [], 2)
        self.assertEqual(revised["forecast"]["forecast_end"], start + 18 * 60)

    def test_calendar_parallel_and_independent_overrun(self):
        running = job(1, state="running", since=90, attempt_since=95, exclusive=True, measurement=True)
        rows = [running, job(2, cores=5), job(3, cores=3, estimate_seconds=10), job(4, cores=8)]
        snap = view(rows, LIMITS, 100, [], 7)
        self.assertEqual(snap["projected"], [[2, 3], [4]])
        self.assertEqual(snap["forecast"]["forecast_end"], 185)
        self.assertEqual(snap["forecast"]["measurement_seconds"], 25)
        self.assertEqual(snap["forecast"]["first_shared_in_seconds"], 25)
        self.assertEqual(snap["jobs"]["waiting"][0]["waits_for"], [1])
        self.assertEqual(snap["graph"]["edges"][0]["kind"], "order")
        self.assertEqual(snap["status"]["sequence"], 7)
        self.assertNotIn("estimated_end", running)
        late = view(rows, LIMITS, 130, [], 8)["forecast"]
        self.assertIsNone(late["forecast_end"])
        self.assertEqual(late["relative_after"], [1])
        self.assertEqual(late["relative_seconds"], 60)
        self.assertEqual(late["overdue"], [])
        self.assertEqual(late["forecast_max_seconds"], 145)
        self.assertEqual(view(rows, LIMITS, 156, [], 9)["forecast"]["overdue"], [1])
        self.assertIsNone(remaining(dict(running, estimate_seconds=None), 120))
        self.assertEqual(remaining(dict(running, estimate_seconds=None, progress=dict(done=1, total=3)), 105), 20)
        self.assertIsNone(remaining(dict(running, retry_state="contaminated"), 100))

    def test_forecast_scenarios_share_parallel_time_and_use_the_same_admission(self):
        rows = [job(1, cores=5, estimate_seconds=120, uncertainty="30%"),
                job(2, cores=3, estimate_seconds=80, uncertainty="40s"),
                job(3, cores=8, estimate_seconds=20)]
        state = view(rows, LIMITS, 200, [], 1)
        summary = state["forecast"]
        self.assertEqual(state["projected"], [[1, 2], [3]])
        self.assertEqual((summary["forecast_min_seconds"], summary["forecast_seconds"],
                          summary["forecast_max_seconds"]), (84, 140, 206))
        self.assertEqual(state["jobs"]["waiting"][0]["estimated_end"], 320)
        self.assertEqual(view([], LIMITS, 200, [], 1)["forecast"]["forecast_max_seconds"], 0)
        for limits, rows in [(dict(LIMITS, paused=True), rows), (LIMITS, [job(4, estimate_seconds=None)]),
                             (LIMITS, [job(4, depends=[4])]), (LIMITS, [job(5, state="uncertain")])]:
            self.assertIsNone(view(rows, limits, 200, [], 2)["forecast"]["forecast_max_seconds"])

    def test_graph_blockers_cycles_warnings_and_owner_attention(self):
        rows = [job(1, state="running", orphan=True), job(2, depends=[3], parent=1), job(3, depends=[2]),
                job(4, review=dict(state="pending", question="ok?", requester="A", impact="Job")),
                job(5, state="uncertain")]
        snap = view(rows, LIMITS, 900, [], 10)
        self.assertEqual(snap["reviews"][0]["ticket"], 4)
        self.assertEqual({p["type"] for p in snap["problems"]}, {"orphan", "long_wait", "cycle", "unconfirmed"})
        self.assertEqual(snap["graph"]["cycles"], [[2, 3, 2]])
        self.assertEqual(snap["jobs"]["running"][0]["waits_for"], [2])
        self.assertIn("logical", {e["kind"] for e in snap["graph"]["edges"]})
        self.assertIsNone(snap["status"]["forecast_seconds"])
        self.assertEqual(cycles({1: [1]}), [[1, 1]])
        self.assertEqual(graph([], [], {}, 0)[0]["edges"], [])

    def test_unknown_estimates_pause_and_exclusive_groups(self):
        rows = [job(n, estimate_seconds=600, exclusive=True, dispatchId="ctx_worker") for n in (1, 2)]
        rows.append(job(3, estimate_seconds=None))
        result, groups = projection([], rows, LIMITS, 100)
        self.assertEqual(result["long_exclusive"], [{"dispatchId": "ctx_worker", "tickets": [1, 2]}])
        self.assertEqual(result["missing_estimates"], [3])
        # The second ten-minute exclusive job does not fit the five minutes left in the first block.
        self.assertEqual(result["first_shared_start"], 700)
        self.assertIsNone(result["forecast_seconds"])
        self.assertEqual(groups, [])
        self.assertIsNone(rows[1]["estimated_start"])
        blocked, _ = projection([], rows, dict(LIMITS, paused=True), 100)
        self.assertIsNone(blocked["forecast_end"])
        self.assertIsNone(rows[0]["estimated_start"])
        empty, _ = projection([], [], LIMITS, 100)
        self.assertEqual(empty["forecast_seconds"], 0)
        self.assertIsNone(empty["forecast_end"])

    def test_relative_unknown_duration_blocks_later_exclusive(self):
        active = [job(1,state="running",exclusive=True,estimate_seconds=None)]
        pending = [job(2,exclusive=True,estimate_seconds=None),job(3)]
        data,_ = projection(active,pending,LIMITS,100)
        self.assertEqual(data["relative_after"],[1])
        self.assertIsNone(data["relative_seconds"])
        self.assertNotIn("relative_start_seconds",pending[1])
        self.assertNotIn("relative_end_seconds",pending[0])

    def test_the_forecast_replays_work_blocks_release_gaps_and_margins_like_admission(self):
        blocks = dict(exclusive_minutes=1, shared_minutes=2)
        limits = dict(LIMITS, blocks=blocks, block=dict(phase="exclusive", since=100))
        rows = [job(1, state="running", since=100, estimate_seconds=60, cores=4),
                job(2, exclusive=True, estimate_seconds=60), job(3, estimate_seconds=29, cores=4),
                job(4, estimate_seconds=30, cores=4, queued=101)]
        state = view(rows, limits, 100, [], 1)
        self.assertEqual(state["status"]["block"], dict(phase="exclusive", since=100))
        self.assertEqual(state["status"]["blocks"], blocks)
        waiting = {j["ticket"]: j for j in state["jobs"]["waiting"]}
        # 29 s plus the 30 s margin ends inside the 60 s release gap, 30 s does not.
        self.assertEqual((waiting[3]["estimated_start"], waiting[2]["estimated_start"]), (100, 160))
        self.assertEqual(waiting[4]["why"], "Exclusive block")
        # Once the exclusive job no longer fits what remains of the block, the shared job goes first.
        self.assertEqual(waiting[4]["estimated_start"], 129)
        self.assertEqual(state["forecast"]["forecast_end"], 220)
        self.assertIsNone(view([], limits, 100, [], 1)["status"]["block"])

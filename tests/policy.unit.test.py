from tempfile import gettempdir
from unittest import TestCase
from omq import Fault
from omq.policy import (resolve, validate, priority, access, permit, can_read, context, fingerprint,
                        labels, payload_for, resources, human, can_end_manual)
from support import actor, host, request, job


class Policy(TestCase):
    def setUp(self):
        _, self.config = host(self)
        self.project = self.config["projects"]["local"]
        self.types = self.project["types"]
        self.owner = actor()

    def submit(self, body, who=None, recipes=False):
        return resolve(self.config, who or self.owner, body, 100, recipes)

    def test_defaults_privileges_and_identity(self):
        validate(self.config)
        body = request(name="exclusive gpu fps benchmark")
        row, payload = self.submit(body)
        self.assertFalse(row["exclusive"])
        self.assertEqual(row["priority"], 0)
        self.assertEqual(row["type_labels"]["en"], "Job")
        self.assertEqual(row["cores"], 1)
        self.assertEqual(payload["argv"], body["argv"])
        self.assertEqual(row["queued"], 100)
        self.assertNotIn("argv", row)
        self.assertEqual(fingerprint(body), fingerprint(dict(body, client_pid=77)))
        self.assertNotEqual(fingerprint(body), fingerprint(dict(body, name="different")))
        for bad in (dict(typo=1), dict(type="unlisted"), dict(name=""), dict(exclusive=1),
                    dict(priority=True), dict(estimate=0), dict(cores=9), dict(env={"OMQ_FAKE": "x"}),
                    dict(argv=[]), dict(dispatch="untrusted", description="Test ownership.", estimate=10),
                    dict(depends=[0]), dict(depends=[1, 1]),
                    dict(depends="bad"), dict(env=[]), dict(argv=["bad\x00"]), dict(project="unknown")):
            with self.subTest(bad=bad), self.assertRaises(Fault):
                self.submit(request(**bad))
        self.assertTrue(can_read(self.owner, row))
        self.assertTrue(can_read(actor("orchestrator"), row))
        self.assertFalse(can_read(actor("agent"), row))
        self.assertTrue(can_read(actor("agent"), dict(row, actor="agent")))
        with self.assertRaises(Fault):
            permit(actor("agent"), "mode")
        permit(actor("orchestrator"), "mode")
        with self.assertRaises(Fault):
            permit(actor("orchestrator"), "headroom")
        permit(actor("panel"), "headroom")
        permit(actor("panel"), "blocks")
        with self.assertRaises(Fault):
            permit(actor("orchestrator"), "blocks")
        with self.assertRaises(Fault):
            self.submit(body, actor("panel"))
        with self.assertRaises(Fault):
            self.submit(body, actor("agent"))
        self.assertEqual(priority(self.owner, -1), -1)

    def test_direct_agent_api_needs_a_description_while_manual_owner_calls_remain_compatible(self):
        worker = dict(actor("agent"), local_exec=True)
        body = request()
        self.assertNotIn("description", self.submit(body)[0])
        with self.assertRaisesRegex(Fault, "description"):
            self.submit(body, worker)
        described = dict(body, description="Compare exclusive GPU and FPS results.")
        with self.assertRaisesRegex(Fault, "estimate"):
            self.submit(described, worker)
        with self.assertRaisesRegex(Fault, "estimate"):
            self.submit(dict(described, dispatch="ctx_worker"))
        row, payload = self.submit(dict(described, estimate=20), worker)
        self.assertEqual(row["description"], described["description"])
        self.assertNotIn("description", payload)
        self.assertFalse(row["measurement"] or row["exclusive"])

    def test_project_defines_meaning_resources_and_approved_recipe(self):
        self.types["bench"] = {"access": "exclusive", "measurement": True, "attempts": 3,
                               "cores": 4, "gpu_slots": 1, "overrides": ["cores"]}
        self.project.update(require_dispatch=True, recipes={"measure": {
            "argv": ["/bin/echo", "ok"], "type": "bench", "cwd": gettempdir()}})
        self.config["projects"]["two"] = {"version": 7, "types": {"bench": {"cores": 2}}}
        validate(self.config)
        row, _ = self.submit(request(type="bench", project="two"))
        self.assertEqual((row["cores"], row["policy_version"], row["exclusive"]), (2, 7, False))
        task = dict(key="a", name="Run", recipe="measure", dispatch="ctx_abc123456789",
                    profile="small", cores=5, estimate=100, size=6, description="Measure startup time.")
        worker = dict(actor("agent"), dispatch=task["dispatch"])
        row, payload = self.submit(task, worker, True)
        self.assertEqual((row["attempt_limit"], row["cores"], row["exclusive"]), (3, 5, True))
        self.assertEqual(payload["argv"][0], "/bin/echo")
        self.assertEqual(row["dispatchId"], task["dispatch"])
        self.assertEqual(row["estimate_author"], "agent")
        for change in (dict(type="job"), dict(cores=3), dict(mem_gb=2), dict(priority=42),
                       dict(project="two"), dict(dispatch="ctx_123456789abc"), dict(cwd="/"),
                       dict(argv=["anything"]), dict(recipe="missing")):
            with self.subTest(change=change), self.assertRaises(Fault):
                self.submit(dict(task, **change), worker, True)
        with self.assertRaises(Fault):
            self.submit(request(type="bench"))
        with self.assertRaises(Fault):
            self.submit(request(), self.owner, True)
        self.assertEqual(context(dict(branch="main", session="s")), {"branch": "main", "session": "s"})

    def test_reviews_and_type_validation(self):
        review = dict(question="Proceed?", impact="Blocks publishing")
        self.assertEqual(human(review, self.owner)["revision"], 1)
        row, _ = self.submit(request(review=review, exclusive=True, exclusive_reason="Profiles the whole machine.",
                                     profile="default", worktree="a"))
        self.assertEqual(row["review"]["requester"], "owner")
        self.assertEqual(row["worktree"], "a")
        self.assertTrue(row["exclusive"])
        self.assertEqual(access(self.owner, {}, {"access": "window", "preempts": True})["window"], True)
        self.assertEqual(labels({"en": "Job", "pl": "Zadanie"})["pl"], "Zadanie")
        self.assertEqual(resources({}, {}, self.config["capacity"])["cores"], 1)
        self.assertIn("env", payload_for(request(), self.owner, self.project, False)[0])
        self.assertTrue(can_read(self.owner, job(1)))
        for item in ({"access": "wrong"}, {"labels": {"pl": "a"}}, {"measurement": True},
                     {"access": "window"}, {"offscreen": 1}, {"overrides": ["role"]}, {"cores": -1},
                     {"measurement": True, "access": "exclusive", "restartable": True}, {"light": 1},
                     {"light": True, "access": "exclusive"}, {"light": True, "preempts": True},
                     {"light": True, "offscreen": True}):
            self.types["bad"] = item
            with self.subTest(item=item), self.assertRaises(Fault):
                validate(self.config)
        with self.assertRaises(Fault):
            access(actor("agent"), {}, {"preempts": True})
        with self.assertRaises(Fault):
            human({"question": "No impact"}, self.owner)

    def test_human_prompt_is_explicit(self):
        self.types["manual"] = dict(access="window", human_prompt={"en":"Please inspect"})
        validate(self.config)
        automatic, _ = self.submit(request(type="manual"))
        self.assertFalse(automatic["manual"])
        self.assertNotIn("human_prompt", automatic)
        self.assertTrue(automatic["window"] and automatic["exclusive"])
        row, _ = self.submit(request(type="manual", manual=True))
        self.assertEqual(row["human_prompt"]["en"], "Please inspect")
        self.assertTrue(row["exclusive"] and row["window"] and row["manual"])
        for flag in ("window", "manual"):
            with self.assertRaises(Fault):
                self.submit(request(**{flag: 1}))
        visible, _ = self.submit(request(window=True))
        self.assertTrue(visible["window"])
        self.assertFalse(visible["exclusive"] or visible["manual"])
        manual, _ = self.submit(request(manual=True))
        self.assertFalse(manual["window"])
        self.assertTrue(manual["manual"] and manual["exclusive"])
        self.assertFalse(manual["restartable"])

    def test_only_running_manual_jobs_can_be_ended_from_a_card(self):
        permit(actor("panel"), "end-manual")
        for role, command in (("panel", "cancel"), ("agent", "end-manual")):
            with self.assertRaises(Fault):
                permit(actor(role), command)
        row = job(1, pid=42, state="running", label="Manual [window]", review={"question": "OK?"})
        self.assertFalse(can_end_manual(row))
        self.assertFalse(can_end_manual(dict(row, human_prompt={"en": "Check the output"})))
        self.assertFalse(can_end_manual(dict(row, window=True)))
        self.assertTrue(can_end_manual(dict(row, manual=True)))
        for state in ("waiting", "granted", "fencing", "uncertain", "cancelled"):
            self.assertFalse(can_end_manual(dict(row, state=state, manual=True)))

    def test_policy_rejects_unknown_fields_and_impossible_host_limits_before_accepting_work(self):
        for invalid in [dict(human_processes="app"), dict(measurement_conflicts=[None]), dict(keep_logs=-1),
                        dict(offscreen_limit=False), dict(long_exclusive_seconds=0), dict(reserve_gb=17),
                        dict(reserve_gbs=1), dict(projects=[]), dict(principals={}), dict(projects={})]:
            with self.subTest(invalid=invalid), self.assertRaises(Fault):
                validate(dict(self.config, **invalid))
        validate(dict(self.config, human_processes=["App"], measurement_conflicts=["Graphics"],
                      keep_logs=0, offscreen_limit=0, reserve_gb=1, long_exclusive_seconds=60))
        agent = self.config["principals"]["agent"]
        for override in (dict(id="owner"), dict(projects=["unknown"]), dict(role="root"),
                         dict(verifier="broken"), dict(local_exec=1), dict(max_priority=-3, min_priority=1)):
            with self.subTest(override=override), self.assertRaises(Fault):
                validate(dict(self.config, principals=dict(self.config["principals"], agent=dict(agent, **override))))
        agent.update(min_priority=1, max_priority=4)
        validate(self.config)
        self.assertEqual(priority(agent, 3), 3)
        with self.assertRaises(Fault):
            priority(agent, 5)

    def test_an_opted_in_project_can_require_priority_estimate_and_dispatch_at_submission(self):
        for override in (dict(require_estimate="yes"), dict(typo=True), dict(types={}),
                         dict(recipes={"build": {"type": "unknown"}}), dict(types={"bad": {"overrides": [{}]}})):
            with self.subTest(override=override), self.assertRaises(Fault):
                validate(dict(self.config, projects={"local": dict(self.project, **override)}))
        self.project.update(require_estimate=True, require_priority=True, require_dispatch=True)
        validate(self.config)
        proposal = request(estimate=40, priority=0, dispatch="ctx_first", description="Check the inputs.")
        for missing in ("dispatch", "priority", "estimate"):
            with self.subTest(missing=missing), self.assertRaises(Fault):
                self.submit({k: v for k, v in proposal.items() if k != missing})
        self.assertEqual(self.submit(proposal)[0]["initial_seconds"], 40)

    def test_explicit_exclusive_access_needs_a_reason_but_configured_access_does_not(self):
        reason = "The profiler needs every core."
        with self.assertRaisesRegex(Fault, "needs exclusive_reason.*one printable line"):
            self.submit(request(exclusive=True))
        for body in (dict(exclusive=True, exclusive_reason="  " + reason), dict(exclusive_reason=reason)):
            row, _ = self.submit(request(**body))
            self.assertEqual((row["exclusive"], row["exclusive_reason"]), (True, reason))
        for bad, message in ((dict(exclusive=False, exclusive_reason=reason), "requests exclusive access"),
                             (dict(exclusive_reason="two\nlines"), "one printable line"),
                             (dict(exclusive_reason="Wy??czno??"), "Letters were lost")):
            with self.subTest(bad=bad), self.assertRaisesRegex(Fault, message):
                self.submit(request(**bad))
        self.types["bench"] = {"access": "exclusive", "measurement": True}
        self.types["solo"] = {"access": "exclusive"}
        validate(self.config)
        for body in (dict(type="bench"), dict(type="solo", exclusive=True), dict(manual=True), dict(manual=True, exclusive=True)):
            with self.subTest(body=body):
                row, _ = self.submit(request(**body))
                self.assertTrue(row["exclusive"])
                self.assertNotIn("exclusive_reason", row)
        self.assertEqual(self.submit(request(type="solo", exclusive_reason=reason))[0]["exclusive_reason"], reason)
        self.assertFalse(self.submit(request(exclusive=False))[0]["exclusive"])

    def test_light_comes_from_the_submission_or_the_type_and_the_submission_wins(self):
        self.types["step"] = {"light": True}
        validate(self.config)
        self.assertTrue(self.submit(request(light=True))[0]["light"])
        self.assertFalse(self.submit(request())[0]["light"])
        self.assertTrue(self.submit(request(type="step"))[0]["light"])
        self.assertFalse(self.submit(request(type="step", light=False))[0]["light"])
        with self.assertRaisesRegex(Fault, "boolean"):
            self.submit(request(light="yes"))

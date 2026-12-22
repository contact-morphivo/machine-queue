from unittest import TestCase
from unittest.mock import Mock
from omq import digest
from omq import CONFLICT, FORBIDDEN, NOT_FOUND, Fault
from omq.api import Api, Cursor, parse
from omq.config import read
from omq.runner import artifacts, files
from support import actor, service, request


class ApiTest(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.api = Api(self.engine, "server")
        self.store = self.engine.store
        self.owner = self.token("owner")
        self.panel = self.token("panel")

    def token(self, name):
        return digest(read(self.engine.home / (name + ".json"))["token"])

    def call(self, uri, body=None, token=None):
        return self.api.request(uri, token or self.owner, body)

    def test_machine_margin_is_revision_checked_and_shared_by_jobs_and_panel(self):
        state = self.call("/api/snapshot", token=self.panel)["status"]
        defaults = state["uncertainty_defaults"]
        self.assertEqual(defaults, dict(percent=20, minimum_seconds=30))
        self.call("/v1/jobs", request(estimate=8))
        change = dict(uncertainty_defaults=dict(percent=5, minimum_seconds=2), previous=defaults, revision=1)
        with self.assertRaises(Fault):
            self.call("/api/uncertainty", dict(change, uncertainty_defaults={}), self.panel)
        result = self.call("/api/uncertainty", change, self.panel)
        self.assertEqual((result["uncertainty_author"], result["uncertainty_at"]), ("panel", 100))
        with self.assertRaises(Fault) as stale:
            self.call("/api/uncertainty", change, self.panel)
        self.assertEqual(stale.exception.status, CONFLICT)
        self.call("/v1/agents", dict(name="worker", local_exec=True, project="local"))
        with self.assertRaises(Fault) as denied:
            self.call("/v1/uncertainty", dict(change, revision=2), self.token("worker"))
        self.assertEqual(denied.exception.status, FORBIDDEN)
        row = self.call("/api/snapshot", token=self.panel)["jobs"]["waiting"][0]
        self.assertEqual((row["initial_uncertainty_seconds"], row["uncertainty_seconds"]), (30, 2))
        edited = dict(ticket=1, revision=1, estimate_seconds=8, previous_uncertainty=None, uncertainty="30%")
        self.call("/api/estimate", edited, self.panel)
        with self.assertRaises(Fault) as changed:
            self.call("/api/estimate", dict(edited, revision=2), self.panel)
        self.assertEqual(changed.exception.status, CONFLICT)
        row = self.call("/api/snapshot", token=self.panel)["jobs"]["waiting"][0]
        self.assertEqual((row["uncertainty_seconds"], row["estimate_max_seconds"]), (3, 11))

    def test_reminder_interval_is_host_scoped_conditional_and_audited(self):
        state = self.call("/api/snapshot", token=self.panel)["status"]
        self.assertEqual(state["reminder_minutes"], 10)
        change = dict(reminder_minutes=4, previous=10, revision=state["revision"])
        for value in (0, 1441, 1.5, True):
            with self.assertRaises(Fault):
                self.call("/api/reminder", dict(change, reminder_minutes=value), self.panel)
        result = self.call("/api/reminder", change, self.panel)
        self.assertEqual((result["reminder_minutes"], result["reminder_author"], result["reminder_at"]),
                         (4, "panel", 100))
        with self.assertRaises(Fault) as stale:
            self.call("/api/reminder", change, self.panel)
        self.assertEqual(stale.exception.status, CONFLICT)
        self.call("/v1/agents", dict(name="worker", local_exec=True, project="local"))
        with self.assertRaises(Fault) as denied:
            self.call("/v1/reminder", dict(reminder_minutes=3, revision=2), self.token("worker"))
        self.assertEqual(denied.exception.status, FORBIDDEN)
        self.assertEqual(self.call("/v1/reminder", dict(reminder_minutes=1440, revision=2))["reminder_minutes"], 1440)

    def test_cancel_records_operator_reason_without_giving_panel_a_kill_capability(self):
        self.call("/v1/jobs", request())
        change = dict(revision=1, reason="Confirmed obsolete")
        for token, body in [(self.panel, change), (self.owner, dict(change, reason="  "))]:
            with self.assertRaises(Fault):
                self.call("/v1/jobs/1/cancel", body, token)
        self.call("/v1/jobs/1/cancel", change)
        result = self.store.history()[0]
        self.assertEqual((result["cancelled_by"], result["cancel_reason"], result["cancel_at"]),
                         ("owner", "Confirmed obsolete", 100))

    def test_scoped_agent_status_hides_other_projects_assignments_and_human_requests(self):
        private = dict(question="Private detail", impact="Shared GPU")
        self.call("/v1/jobs", request("private", review=private, dispatch="ctx_private", estimate=60,
                                      description="Compare private data."))
        for i in range(2):
            self.call("/v1/jobs", request(str(i), dispatch="ctx_private", exclusive_reason="Holds the whole machine.", estimate=1000,
                                          description="Check private results."))
        self.call("/v1/agents", dict(name="worker", local_exec=True, project="local"))
        token = self.token("worker")
        self.call("/v1/jobs", request("mine", description="Check the draft.", estimate=20,
                                      review=dict(private, question="My detail")), token)
        state = self.call("/v1/snapshot", token=token)
        self.assertEqual(len(state["jobs"]["waiting"]), 1)
        self.assertEqual(state["reviews"][0]["question"], "My detail")
        self.assertNotIn("Private detail", str(state))
        self.assertNotIn("private data", str(state))
        self.assertNotIn("ctx_private", str(state))
        self.assertNotIn("ctx_private", str(self.call("/v1/forecast", token=token)))
        self.assertEqual(state["forecast"]["exclusive_seconds"], 2000)
        self.assertEqual(self.call("/v1/forecast")["long_exclusive"][0]["dispatchId"], "ctx_private")
        with self.assertRaises(Fault):
            self.call("/api/graph", token=token)

    def test_paths_health_snapshot_and_machine_identity(self):
        self.assertEqual(parse("/v1/events?after=15"), ("/v1/events", {"after": "15"}))
        for bad in ("/v1/events?after=1&after=2", "/api/health#x", "http://host/v1/health", "/x?bad"):
            with self.assertRaises(Fault):
                parse(bad)
        self.assertEqual(self.call("/v1/health")["instance"], "server")
        with self.assertRaises(Fault) as auth:
            self.call("/v1/health", token="bad")
        self.assertEqual(auth.exception.status, FORBIDDEN)
        self.call("/v1/jobs", request(estimate=8))
        data = self.call("/api/snapshot", token=self.panel)
        self.assertEqual(data, self.call("/v1/snapshot"))
        self.assertEqual(data["forecast"], self.call("/v1/forecast"))
        self.assertEqual(data["graph"], self.call("/api/graph"))
        self.assertEqual(data["problems"], self.call("/api/problems"))
        self.assertEqual(self.call("/v1/events?after=0")["events"][0]["kind"], "submitted")
        self.assertEqual(self.call("/v1/history")["history"], [])
        self.assertEqual(self.call("/v1/jobs/1")["attempts"], [])
        self.assertIsNone(self.call("/v1/estimates", dict(profile="profile"))["seconds"])
        self.assertTrue(self.call("/v1/backup", {"name":"verified"})["name"].endswith(".sqlite3"))
        self.assertTrue((self.engine.home / "backups" / "verified.sqlite3").is_file())
        self.assertEqual(self.call("/v1/inventory", {"active": [], "ended": []}), {})
        self.assertEqual(self.call("/v1/mode", {"mode": "shortest", "revision": 1})["mode"], "shortest")
        self.assertEqual(self.call("/v1/jobs/1/priority", {"priority": 1, "revision": 1})["priority"], 1)

    def test_refusals(self):
        self.call("/v1/jobs", request())
        for path, body in [("/v1/jobs?x=5", {}), ("/v1/jobs", []), ("/v1/snapshot?a=1", None),
                           ("/v1/events?after=-1", None), ("/v1/jobs/1/logs?offset=bad", None),
                           ("/v1/backup", {"name":"../escape"}), ("/api/cancel", {"ticket": 1}),
                           ("/v1/inventory?a=2", {})]:
            with self.subTest(path=path), self.assertRaises(Fault):
                self.call(path, body)
        for route in ["/v1/unknown", "/v1/jobs/1/notreal"]:
            for body in (None, {}):
                with self.assertRaises(Fault) as failure:
                    self.call(route, body)
                self.assertEqual(failure.exception.status, NOT_FOUND)
        for path, token, body in [("/v1/jobs", self.panel, request()),
                                  ("/v1/backup", self.panel, {"name":"x"}),
                                  ("/v1/jobs/1/logs", self.panel, None),
                                  ("/v1/jobs/1", self.token("agent"), None),
                                  ("/v1/events", self.token("agent"), None)]:
            with self.assertRaises(Fault) as rejection:
                self.call(path, body, token)
            self.assertEqual(rejection.exception.status, FORBIDDEN)
        with self.store.tx():
            self.store.db.execute("DELETE FROM events")
            self.store.event(None, 1, "owner", "new", {})
        with self.assertRaises(Fault) as gone:
            self.call("/v1/events?after=0")
        self.assertEqual(gone.exception.status, CONFLICT)

    def test_panel_edits_and_cas(self):
        self.call("/v1/jobs", request())
        self.call("/api/mode", dict(mode="throughput", previous="priority", revision=1), self.panel)
        with self.assertRaises(Fault):
            self.call("/api/mode", dict(mode="shortest", previous="priority", revision=1), self.panel)
        self.call("/api/headroom", dict(headroom=dict(cpu_percent=12, ram_gb=1), revision=2), self.panel)
        self.call("/api/blocks", dict(blocks=dict(exclusive_minutes=5, shared_minutes=10),
                                      previous=dict(exclusive_minutes=15, shared_minutes=20), revision=3), self.panel)
        self.call("/v1/blocks", dict(blocks=dict(exclusive_minutes=6, shared_minutes=10), revision=4))
        self.call("/api/estimate", dict(ticket=1, estimate_seconds=11, previous=None, revision=1), self.panel)
        self.call("/api/priority", dict(ticket=1, priority=1, previous=0, revision=2), self.panel)
        self.assertEqual(self.store.get(1)["priority"], 1)
        self.assertEqual(self.store.get(1)["estimate_seconds"], 11)
        self.assertEqual(self.store.settings()["mode"], "throughput")
        self.assertEqual(self.store.settings()["headroom"]["ram_gb"], 1)
        self.assertEqual(self.store.settings()["blocks"], dict(exclusive_minutes=6, shared_minutes=10))

    def test_supervisor_authentication_and_private_output(self):
        self.call("/v1/jobs", request())
        self.engine.step()
        task = self.engine.launch.call_args[0][0]
        body = dict(generation=1, pid=22, born=101.2)
        with self.assertRaises(Fault):
            self.call("/v1/jobs/1/start", body)
        self.assertEqual(self.call("/v1/jobs/1/start", body, digest(task["token"])), dict(action="run"))
        artifacts(self.engine.home).mkdir()
        files(self.engine.home, 1, 1).write_bytes(b"abc")
        self.assertEqual(self.call("/v1/jobs/1/logs?offset=1"), dict(data="YmM=", offset=3, finished=False))
        self.assertEqual(self.api.read(actor(), "/v1/jobs/1", {})["pid"], 22)

    def test_panel_dispatch_reports_are_limited_to_liveness(self):
        self.call("/v1/jobs",request(dispatch="ctx_user", estimate=60, description="Check ownership."))
        self.call("/api/inventory",dict(active=["ctx_user"],ended=[]),self.panel)
        self.assertFalse(self.store.get(1)["owner_unconfirmed"])
        self.call("/api/inventory",dict(active=[],ended=["ctx_user"]),self.panel)
        self.assertTrue(self.store.get(1)["orphan"])
        self.assertEqual(self.store.get(1)["state"],"waiting")
        with self.assertRaises(Fault):
            self.call("/api/inventory",dict(active=[],ended=[],cancel=[1]),self.panel)

    def test_a_held_read_waits_past_the_cursor_and_answers_like_an_immediate_read(self):
        self.call("/v1/jobs", request())
        hold = self.engine.waits.hold = Mock(return_value=True)
        row = self.call("/v1/jobs/1")
        self.assertEqual(self.call("/v1/jobs/1?version=0&wait=25"), row)
        hold.assert_not_called()
        self.assertEqual(self.call(f"/v1/jobs/1?wait=25&version={row['version']}"), row)
        ready, seconds, probe = hold.call_args.args
        self.assertEqual((seconds, probe), (25, None))
        self.assertFalse(ready())
        self.call("/v1/jobs/1/priority", {"priority": 1, "revision": row["version"]})
        self.assertTrue(ready())
        self.engine.step()
        hold.return_value = False
        self.assertEqual(self.call("/v1/jobs/1/logs?offset=0&wait=3"), dict(data="", offset=0, finished=False))
        ready, seconds, probe = hold.call_args.args
        self.assertEqual((seconds, probe(), ready()), (3, 0, False))
        artifacts(self.engine.home).mkdir()
        files(self.engine.home, 1, 1).write_bytes(b"abc")
        self.assertEqual((probe(), ready()), (3, True))
        self.assertEqual(self.call("/v1/jobs/1/logs?wait=3&offset=3")["offset"], 3)
        with self.store.tx():
            job = self.store.get(1)
            job["logs_removed"] = True
            self.store.refresh(job)
        self.assertTrue(Cursor(self.engine, 1, True, 3).ready())
        job.update(logs_removed=False, state="cancelled")
        with self.store.tx():
            self.store.refresh(job)
        self.assertTrue(Cursor(self.engine, 1, True, 3).ready())
        self.assertEqual(hold.call_count, 3)

    def test_a_held_read_checks_access_first_and_identifies_its_principal_again(self):
        self.call("/v1/agents", dict(name="worker", local_exec=True, project="local"))
        worker = self.token("worker")
        self.call("/v1/jobs", request(description="Check access.", estimate=10), worker)
        self.call("/v1/jobs", request(key="owner"))
        hold = self.engine.waits.hold = Mock(return_value=True)
        for path, status in [("/v1/jobs/1?wait=26&version=1", 400), ("/v1/jobs/1?wait=x", 400),
                             ("/v1/jobs/1?wait=1&version=1&x=2", 400), ("/v1/jobs/1/logs?wait=1&version=1", 400),
                             ("/v1/jobs/1/priority?wait=1", NOT_FOUND), ("/v1/jobs/2?wait=1&version=1", FORBIDDEN)]:
            with self.subTest(path=path), self.assertRaises(Fault) as refused:
                self.call(path, token=worker)
            self.assertEqual(refused.exception.status, status)
        hold.assert_not_called()
        hold.side_effect = lambda *args: bool(self.call("/v1/revoke", dict(name="worker")))
        with self.assertRaises(Fault) as revoked:
            self.call("/v1/jobs/1?wait=1&version=1", token=worker)
        self.assertEqual(revoked.exception.status, FORBIDDEN)
        hold.assert_called_once()

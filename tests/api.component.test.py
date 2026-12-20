"""A panel and an MCP client share a revision stream and cannot double-apply edits."""
from concurrent.futures import ThreadPoolExecutor
from unittest import TestCase

from omq import digest
from omq import CONFLICT, Fault
from omq.api import Api
from omq.config import read
from omq.leases import receipt
from omq.mcp import rpc
from support import request, service


class ControlPlane(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.api = Api(self.engine, "service")
        self.host = {"machine": self.engine.config["machine"], "instance": self.api.instance}

    def token(self, role):
        return digest(read(self.engine.home / (role + ".json"))["token"])

    def test_end_manual_holds_the_reservation_until_the_supervisor_confirms_exit(self):
        self.engine.config["projects"]["local"]["types"]["inspect"] = dict(
            access="window", human_prompt={"en": "Inspect the preview"})
        owner, panel = self.token("owner"), self.token("panel")
        self.api.request("/v1/jobs", owner, request(type="inspect", manual=True))
        self.api.request("/v1/jobs", owner, request(key="next"))
        def running():
            return self.api.request("/api/snapshot", panel)["jobs"]["running"][0]
        self.engine.step()
        self.assertFalse(running()["can_end_manual"])
        token = self.engine.launch.call_args.args[0]["token"]
        self.engine.signal(1, digest(token), "start", dict(generation=1, pid=42, born=100))
        row = running()
        self.assertTrue(row["can_end_manual"])
        body = dict(ticket=row["ticket"], pid=row["pid"], since=row["since"], revision=row["version"])
        self.api.request("/api/end-manual", panel, body)
        self.assertFalse(running()["can_end_manual"])
        with self.assertRaises(Fault) as duplicate:
            self.api.request("/api/end-manual", panel, body)
        self.assertEqual(duplicate.exception.status, CONFLICT)
        self.engine.step()
        self.assertEqual(self.engine.store.get(2)["state"], "waiting")
        self.engine.signal(1, digest(token), "release", dict(generation=1, receipt=receipt(token, 1, -9)))
        self.engine.step()
        self.assertEqual(self.engine.store.get(1)["state"], "cancelled")
        self.assertEqual(self.engine.store.get(2)["state"], "granted")

    def invoke(self, name, args):
        body = dict(jsonrpc="2.0", method="tools/call", id=1,
                    params=dict(name="queue_" + name, arguments=dict(self.host, **args)))
        return rpc(self.api, self.token("orchestrator"), body)["result"]

    def test_concurrent_mcp_and_panel_edits_commit_one_mode_and_detect_stale_instance(self):
        def panel():
            try:
                self.api.request("/api/mode", self.token("panel"),
                                 dict(revision=1, previous="priority", mode="shortest"))
                return True
            except Fault as fault:
                self.assertEqual(fault.status, CONFLICT)
                return False
        def agent():
            return not self.invoke("set_mode", dict(revision=1, previous="priority", mode="throughput"))["isError"]
        with ThreadPoolExecutor(2) as pool:
            writes = [pool.submit(call) for call in (panel, agent)]
        self.assertEqual(sum(f.result() for f in writes), 1)
        status = self.api.request("/api/snapshot", self.token("panel"))["status"]
        self.assertEqual(status["revision"], 2)
        self.api = Api(self.engine, "replacement")
        self.assertTrue(self.invoke("set_mode", dict(revision=2, previous=status["mode"], mode="priority"))["isError"])
        self.assertEqual(self.engine.store.settings()["mode"], status["mode"])

    def test_mcp_recipe_and_web_edits_share_one_estimate_and_one_ticket(self):
        self.engine.config["projects"]["local"]["recipes"] = {"test": request(type="job")}
        args = dict(recipe="test", name="Run checks", priority=4, estimate=100, key="same",
                    description="Verify the release before packaging.")
        result = self.invoke("submit", args)["structuredContent"]
        self.assertEqual(result["ticket"], 1)
        self.api.request("/api/estimate", self.token("panel"), {
            "revision": 1, "ticket": 1, "previous": 100, "estimate_seconds": 18})
        self.assertEqual(self.invoke("submit", args)["structuredContent"]["ticket"], 1)
        self.assertEqual(self.api.request("/v1/forecast", self.token("orchestrator"))["forecast_seconds"], 18)
        self.engine.step()
        self.engine.launch.assert_called_once()

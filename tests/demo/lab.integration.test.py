"""Failure paths corresponding to a misdirected agent and a stale client."""
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tests.demo.lab import Host
from tests.demo.record import ATLAS, compilation


class LabIntegration(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(TemporaryDirectory()))
        self.host = Host(stack, root / "test", (10, 24, 1), ATLAS)
        self.build, self.validation, self.measure = compilation(self.host)

    def test_agent_sees_only_its_jobs_and_cannot_change_machine_policy(self):
        own = self.host.invoke("ada", "snapshot")
        self.assertEqual(list(own["recipes"]), ["compiler"])
        self.assertEqual([j["ticket"] for j in own["jobs"]["running"]], [self.build])
        self.assertEqual(own["jobs"]["waiting"], [])
        self.assertTrue(self.host.try_tool("ada", "job", ticket=self.measure)["isError"])
        self.assertNotIn("queue_set_mode", self.host.tools("ada"))
        self.assertIn("queue_set_mode", self.host.tools("orchestrator"))

    def test_restart_rejects_an_old_request_then_a_fresh_one_succeeds(self):
        host = self.host
        old = host.invoke("ada", "snapshot")["status"]
        job = host.invoke("ada", "job", ticket=self.build)
        args = dict(ticket=self.build, generation=1, done=1, total=2, stage="Libraries")
        host.restart()
        result = host.try_tool("ada", "progress", machine=old["machine"], instance=old["instance"],
                               revision=job["version"], **args)
        self.assertTrue(result["isError"])
        self.assertIn("instance", result["content"][0]["text"].lower())
        self.assertFalse(host.invoke("ada", "job", ticket=self.build).get("progress"))
        host.change("ada", "progress", **args)
        self.assertEqual(host.invoke("ada", "job", ticket=self.build)["progress"]["done"], 1)

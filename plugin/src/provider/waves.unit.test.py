"""The adapter asks the configured policy about each start. The test specifies an artificial answer."""
import io
import json
from pathlib import Path
import runpy
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

ADAPTER = str(Path(__file__).with_name("waves.py"))


def ticket(number):
    return dict(ticket=number, priority=2, since=120, cores=1, mem_gb=0, gpu_slots=0,
                exclusive=False, **{"class": "other"})


class WavesTest(unittest.TestCase):
    def setUp(self):
        self.module = runpy.run_path(ADAPTER)
        self.data = dict(sample=150, cores=10, waiting=[ticket(n) for n in (11, 12, 13)])

    def test_policy_groups_and_clock(self):
        calls = []

        def decide(job, running, waiting, cores, games, reserve, memory):
            calls.append(job.ticket)
            self.assertEqual(job.since, 970)
            self.assertEqual(cores, 10)
            self.assertNotIn(job, waiting)
            self.assertIsNone(games)
            self.assertEqual(memory, "")
            if job.ticket == 11 and (running or waiting):
                return 12, "hold"
            return "-", ""

        policy = {"Job": SimpleNamespace, "decision": decide}
        self.assertEqual(self.module["groups"](policy, self.data, 1000), [[12, 13], [11]])
        self.assertEqual(calls, [11, 12, 13, 11])

    def test_no_progress_cancels_the_projection(self):
        policy = {"Job": SimpleNamespace, "decision": lambda *_: ("-", "external wait")}
        self.assertIsNone(self.module["groups"](policy, self.data, 1000))

    def test_only_the_explicit_manual_field_can_promote_a_task(self):
        project = ticket(7)
        project["class"] = "window"
        request = self.module["request"]
        self.assertFalse(request(SimpleNamespace, project, 0).manual)
        self.assertFalse(request(SimpleNamespace, dict(ticket(8), window=True), 0).manual)
        self.assertTrue(request(SimpleNamespace, dict(ticket(9), manual=True), 0).manual)

    def test_adapter_loads_only_the_configured_module(self):
        policy = {"Job": SimpleNamespace, "decision": lambda *_: ("-", "")}
        self.data["waiting"][0]["class"] = "window"
        entry = runpy.run_path
        with patch.object(sys, "argv", [ADAPTER, "policy.py"]), \
                patch("runpy.run_path", return_value=policy) as load, \
                patch("sys.stdin", io.StringIO(json.dumps(self.data))), \
                patch("sys.stdout", new_callable=io.StringIO) as output, patch("time.time", return_value=150):
            entry(ADAPTER, run_name="__main__")
            load.assert_called_once_with("policy.py")
            self.assertEqual(json.loads(output.getvalue()), [[11, 12, 13]])


if __name__ == "__main__":
    unittest.main()

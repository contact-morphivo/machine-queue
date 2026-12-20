from subprocess import CompletedProcess, TimeoutExpired
from unittest import TestCase
from unittest.mock import Mock
import json

from omq.orca import Orca
from support import job

DISPATCH = "ctx_0123456789ab"
RUN = "run_123abc"
IDENTITY = dict(dispatchId=DISPATCH, runId=RUN)


def response(result, ok=True, code=0):
    return CompletedProcess([], code, json.dumps(dict(ok=ok, result=result)).encode())


class Transport(TestCase):
    def setUp(self):
        self.queue = job(37, label="A\nlabel", dispatchId=DISPATCH, trusted_dispatch=True,
                         attempt=2, attempt_limit=3, retry_reason="competing process")
        self.cli = Mock(side_effect=[response(IDENTITY), response({"id": "test"})])
        self.adapter = Orca({"OMQ_ORCA_CLI": "/demo/orca"}, self.cli)

    def send(self, current=True):
        return self.adapter("node", self.queue, 90, lambda: current)

    def test_external_messages_use_host_configuration_and_a_server_confirmed_run(self):
        self.assertEqual(self.send(), "sent")
        lookup, send = self.cli.call_args_list
        self.assertIn(DISPATCH, lookup.args[0])
        self.assertIn("run:" + RUN, send.args[0])
        self.assertIn("escalation", send.args[0])
        self.assertNotIn(self.queue["label"], send.args[0])
        self.assertNotIn("shell", send.kwargs)
        for part in ("#37", "node", DISPATCH, "90", "30", "2/3", "competing process", "A\\nlabel", "set-estimate 37"):
            self.assertIn(part, send.kwargs["input"].decode())

    def test_opt_in_and_verified_ownership_prevent_arbitrary_user_supplied_routes(self):
        self.assertEqual(Orca({}, self.cli)("node", self.queue, 90, lambda: True), "local")
        self.queue.update(trusted_dispatch=False)
        self.assertEqual(self.send(), "local")
        self.queue.pop("dispatchId")
        self.assertEqual(self.send(), "local")
        self.cli.assert_not_called()
        self.adapter = Orca(dict(OMQ_ORCA_CLI="orca.exe", OMQ_ORCA_RUN=RUN), self.cli)
        self.queue.update(estimate_seconds=None)
        self.assertEqual(self.send(), "sent")
        self.assertIn("no estimate", self.cli.call_args.kwargs["input"].decode())
        self.assertIn("run:" + RUN, self.cli.call_args.args[0])

    def test_resolution_errors_and_stale_tickets_do_not_send(self):
        self.assertEqual(self.send(False), "retry")
        for value in (response([], False), response([]), response(IDENTITY, code=1), response(dict(IDENTITY, runId="-x")),
                      response(dict(IDENTITY, dispatchId="other")), OSError(), TimeoutExpired("orca", 1),
                      CompletedProcess([], 0, b"invalid")):
            self.cli.side_effect = [value]
            self.assertEqual(self.send(), "retry")
        self.assertFalse(any("send" in call.args[0] for call in self.cli.call_args_list))
        self.cli.side_effect = [response(IDENTITY), response({}, ok=False)]
        self.assertEqual(self.send(), "retry")

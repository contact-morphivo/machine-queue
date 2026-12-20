"""A process receives the requested arguments only after a committed start."""
from io import BytesIO
import json
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from omq import digest
from omq import LEASE_SECONDS
from omq.runner import gate
from support import actor, request, service


class ExecutionAuthorization(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.engine.mutate(actor(), "submit", request(interactive=True))
        self.engine.step()
        self.task = self.engine.launch.call_args.args[0]
        self.child = SimpleNamespace(pid=27, stdin=BytesIO())

    def start(self, **overrides):
        def send(home, task, op, **data):
            self.assertEqual(self.child.stdin.getvalue(), b"")
            return self.engine.signal(task["ticket"], digest(task["token"]), op, dict(data, generation=task["generation"]))
        with patch("omq.runner.psutil.Process") as proc:
            proc.return_value.create_time.return_value = 30
            return gate(self.child, self.engine.home, dict(self.task, **overrides), send)

    def test_denied_start_sends_nothing_and_a_valid_start_cannot_be_replayed(self):
        self.assertFalse(self.start(token="other"))
        self.assertFalse(self.start(generation=2))
        self.assertTrue(self.start())
        payload = json.loads(self.child.stdin.getvalue())
        self.assertEqual(payload["env"]["OMQ_CLIENT"], "owner")
        self.assertEqual(self.engine.store.get(1)["state"], "running")
        self.child.stdin = BytesIO()
        self.assertFalse(self.start())
        self.assertFalse(self.child.stdin.getvalue())

    def test_no_late_start_after_grant_expired_even_before_reconciliation(self):
        self.engine.clock().advance(LEASE_SECONDS)
        self.assertFalse(self.start())
        self.assertFalse(self.child.stdin.getvalue())
        self.engine.step()
        self.assertEqual(self.engine.store.get(1)["state"], "unconfirmed")

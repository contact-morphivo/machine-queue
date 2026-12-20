"""Exercise the CLI through the authenticated in-process API."""
from io import StringIO
import json
from unittest import TestCase

from omq import digest
from omq import FORBIDDEN, Fault
from omq.api import Api
from omq.cli import dispatch, parser
from omq.config import read
from support import service


class LocalAgent(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.cli = parser({})
        self.api = Api(self.engine, "server")

    def execute(self, principal, *args):
        token = digest(read(self.engine.home / (principal + ".json"))["token"])
        out = StringIO()
        def send(uri, body=None):
            return self.api.request(uri, token, body)
        code = dispatch(self.cli.parse_args(args), send, out, StringIO(), {"LEVEL": "test", "SECRET": "private"})
        self.assertEqual(code, 0)
        return json.loads(out.getvalue())

    def test_dispatch_bound_command_copies_only_explicit_environment_and_survives_revocation(self):
        self.execute("owner", "authorize", "alice", "--project", "local", "--local-exec",
                     "--dispatch", "ctx_alice", "--workspace", "Panel work")
        ticket = self.execute("alice", "run", "--key", "single", "--env", "LEVEL", "--detach",
                              "--interactive", "--name", "Build", "--description", "Validate the build.", "--estimate", "80",
                              "--", "build", "--check")
        job = self.execute("alice", "job", str(ticket))
        self.assertEqual(job["description"], "Validate the build.")
        self.assertEqual((job["actor"], job["dispatchId"], job["workspace"]), ("alice", "ctx_alice", "Panel work"))
        self.assertNotIn("env", job)
        self.engine.step()
        task = self.engine.launch.call_args.args[0]
        self.assertEqual(task["payload"]["env"], {"LEVEL": "test"})
        self.assertEqual(task["payload"]["argv"], ["build", "--check"])
        self.assertTrue(task["interactive"])
        with self.assertRaises(Fault) as caught:
            self.execute("agent", "job", str(ticket))
        self.assertEqual(caught.exception.status, FORBIDDEN)
        self.execute("owner", "revoke", "alice")
        self.assertEqual(self.execute("owner", "job", str(ticket))["state"], "granted")
        self.engine.launch.assert_called_once()

    def test_human_review_uses_question_revision_then_frees_slot_for_submission(self):
        self.execute("owner", "run", "--detach", "--review", "Continue?", "--impact", "Uses GPU", "--", "work")
        self.engine.step()
        self.engine.launch.assert_not_called()
        self.assertEqual(len(self.execute("owner", "status")["reviews"]), 1)
        self.execute("owner", "answered", "1", "--question-revision", "1")
        self.engine.step()
        self.engine.launch.assert_called_once()

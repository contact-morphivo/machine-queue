from base64 import b64encode
from unittest import TestCase
from omq import digest
from omq import CONFLICT, FORBIDDEN, Fault
from omq.api import Api
from omq.config import read
from omq.console import Console, SESSION_SECONDS, INPUT_LIMIT, decode
from omq.leases import grant
from support import actor, clock, job, service, request


class ConsoleTest(TestCase):
    def setUp(self):
        self.now = clock()
        self.console = Console()
        self.job = job(1, interactive=True)
        self.token, self.lease = grant(self.job, self.now)
        self.job["state"] = "running"
        self.owner = actor()
        self.data = b64encode(b"answer\n").decode()

    def send(self, operation, who=None, **options):
        return self.console.write(self.job, self.now, who or self.owner, operation, dict(generation=1, **options))

    def poll(self):
        return self.console.poll(self.job, self.now, self.lease, digest(self.token), {"generation": 1})

    def test_exclusive_attachment_replay_and_detach(self):
        self.assertEqual(self.poll(), {})
        key = self.send("attach")["key"]
        with self.assertRaises(Fault) as busy:
            self.send("attach")
        self.assertEqual(busy.exception.status, CONFLICT)
        with self.assertRaises(Fault):
            self.send("input", serial=1, key="different", data=self.data)
        self.assertEqual(self.send("input", key=key, serial=1, data=self.data, cols=80, rows=40), {})
        with self.assertRaises(Fault):
            self.send("input", key=key, serial=1, data=self.data)
        self.send("input", key=key, serial=2, data=self.data)
        self.assertEqual(self.poll(), dict(data=b64encode(b"answer\n"*2).decode(), rows=40, cols=80))
        self.assertEqual(self.poll(), {})
        self.send("input", key=key, serial=3, data="")
        self.assertEqual(self.send("detach", key=key), {})
        self.assertNotEqual(self.send("attach")["key"], key)
        self.console.prune([], self.now)
        self.assertFalse(self.console.live)

    def test_scope_and_expiry_discard_pending_input(self):
        for role in ["agent", "panel", "orchestrator"]:
            with self.assertRaises(Fault) as denied:
                self.send("attach", actor(role))
            self.assertEqual(denied.exception.status, FORBIDDEN)
        key = self.send("attach")["key"]
        self.send("input", key=key, serial=1, data=self.data)
        self.now.advance(SESSION_SECONDS)
        self.assertEqual(self.poll(), {})
        self.console.prune([self.job], self.now)
        self.assertFalse(self.console.live)
        with self.assertRaises(Fault):
            self.send("input", key=key, serial=2, data=self.data)
        self.assertNotEqual(key, self.send("attach")["key"])
        self.job["attempt"] += 1
        self.console.prune([self.job], self.now)
        self.assertFalse(self.console.live)
        with self.assertRaises(Fault):
            self.send("attach")
        with self.assertRaises(Fault):
            self.poll()
        self.job.update(attempt=1, interactive=False)
        with self.assertRaises(Fault):
            self.send("attach")

    def test_frame_limits_and_lease(self):
        empty = dict(generation=1)
        with self.assertRaises(Fault):
            self.console.poll(self.job, self.now, self.lease, "invalid", empty)
        key = self.send("attach")["key"]
        for frame in [{"cols":1}, {"cols": 0, "rows":30}, {"data":"bad!"}, {"data":7},
                      {"data":b64encode(b"a" * (INPUT_LIMIT+1)).decode()}]:
            with self.assertRaises(Fault):
                self.send("input", key=key, serial=1, **frame)
        self.assertEqual(decode(self.data), b"answer\n")
        self.send("input", key=key, serial=1, data=b64encode(b"x" * INPUT_LIMIT).decode())
        with self.assertRaises(Fault):
            self.send("input", key=key, serial=2, data=self.data)
        self.now.advance(99)
        with self.assertRaises(Fault):
            self.poll()

    def test_scoped_http_paths_do_not_store_keystrokes(self):
        engine = service(self)
        api = Api(engine, "test")
        token = digest(read(engine.home / "owner.json")["token"])
        root = "/v1/jobs/1/"
        api.request("/v1/jobs", token, request(interactive=True))
        engine.step()
        secret = digest(engine.launch.call_args[0][0]["token"])
        api.request(root + "start", secret, dict(generation=1, pid=45, born=100))
        key = api.request(root + "attach", token, {"generation":1})["key"]
        api.request(root + "input", token, dict(generation=1, key=key, serial=1, data=self.data))
        self.assertEqual(api.request(root+"console", secret, {"generation":1}), dict(data=self.data))
        self.assertNotIn(self.data, str(engine.store.events(0)))
        self.assertNotIn(key, str(engine.snapshot()))
        api.request(root + "detach", token, dict(generation=1, key=key))

from unittest import TestCase
from omq import digest
from omq import CONFLICT, FORBIDDEN, Fault
from omq.api import Api
from omq.config import read, private_write, connect_info
from omq.identities import identify, issue, retire
from omq.policy import resolve
from support import actor, service, request


class Identities(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.store = self.engine.store
        self.home = self.engine.home
        self.config = self.engine.config
        self.spec = dict(name="worker_test", project="local", dispatch="ctx_owner", worktree="/repo",
                         session="agent-1", local_exec=True)
        self.owner = actor()
        self.api = Api(self.engine, "server")
        self.token = digest(read(self.home/"owner.json")["token"])
        private_write(self.home / "runtime.json", dict(machine=self.config["machine"], port=1, instance="a"))

    def test_agent_scope_and_clean_revocation(self):
        output = self.api.request("/v1/agents", self.token, self.spec)
        self.assertNotIn("verifier", output)
        self.assertNotIn("token", output)
        token = connect_info(self.home, "worker_test")["verifier"]
        claim = identify(self.engine, token)
        self.assertEqual(claim["role"], "agent")
        self.assertEqual(identify(self.engine, self.token), self.config["principals"]["owner"])
        self.assertNotIn(read(self.home / "worker_test.json")["token"], str(self.store.events(0)))
        self.assertEqual(self.store.events(0)[0]["actor"], "owner")
        body = request(interactive=True, description="Confirm interactive input.", estimate=30)
        result = self.api.request("/v1/jobs", token, body)
        self.assertEqual(result["dispatchId"], "ctx_owner")
        self.assertEqual((result["session"], result["worktree"], result["actor"]), ("agent-1", "/repo", "worker_test"))
        self.assertEqual(result["interactive"], True)
        with self.assertRaises(Fault):
            resolve(self.config, claim, dict(body, dispatch="ctx_else"), 0)
        with self.assertRaises(Fault):
            resolve(self.config, claim, dict(body, session="other"), 0)
        with self.assertRaises(Fault):
            resolve(self.config, claim, body, 0, recipes_only=True)
        self.assertEqual(self.api.request("/v1/revoke", self.token, {"name":"worker_test"})["revoked"], "worker_test")
        with self.assertRaises(Fault) as missing:
            identify(self.engine, token)
        self.assertEqual(missing.exception.status, FORBIDDEN)
        self.assertEqual(self.store.get(1)["state"], "waiting")
        with self.assertRaises(Fault) as reuse:
            issue(self.engine, self.owner, self.spec)
        self.assertEqual(reuse.exception.status, CONFLICT)
        with self.assertRaises(Fault):
            retire(self.engine, self.owner, {"name":"worker_test"})

    def test_invalid_claims_and_recipe_only_by_default(self):
        for change in (dict(name="owner"),dict(name=""),dict(name="../worker"),dict(name="policy"),
                       dict(dispatch="bad"),dict(project="other"),dict(local_exec="yes"),dict(role="owner")):
            with self.subTest(change=change), self.assertRaises(Fault):
                issue(self.engine, self.owner, dict(self.spec, **change))
        for action in (issue, retire):
            with self.assertRaises(Fault):
                action(self.engine, actor("agent"), self.spec)
        issue(self.engine, self.owner, dict(name="plain", project="local"))
        token = connect_info(self.home, "plain")["verifier"]
        with self.assertRaises(Fault):
            self.api.request("/v1/jobs", token, request())
        with self.assertRaises(Fault):
            resolve(self.config, self.owner, request(interactive=1), 0)
        with self.assertRaises(Fault):
            resolve(self.config, self.owner, request(interactive=True, parent={}), 0)
        with self.assertRaises(Fault):
            self.api.request("/v1/agents", self.token, dict(name="plain", project="local"))
        with self.assertRaises(Fault):
            issue(self.engine, self.owner, dict(name="Worker_Test", project="local"))

from io import BytesIO
from unittest import TestCase
from unittest.mock import patch, Mock
from http import HTTPStatus
from threading import Event
from types import SimpleNamespace
import json
import os

import psutil

from omq import LOOPBACK, REQUEST_LIMIT, TIMEOUT, Fault, digest
from omq.config import read, private_write
from omq.httpd import Handler, Scheduler, Server, serve, object_body, binding, authenticate_request
from omq.api import Api
from omq.leases import scope
from omq.proofs import (CHALLENGE_PATH, CHALLENGE_SECONDS, HEADER, LEASE, PARENT_HEADER, Challenges, authorization,
                        parent_proof, server_proof)
from support import request, service


class HTTP(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.api = Api(self.engine, "new")
        self.machine = self.engine.config["machine"]
        self.home = self.engine.home
        self.credentials = read(self.home / "owner.json")
        self.identity = ("owner", digest(self.credentials["token"]))
        self.headers = {"Host": LOOPBACK + ":4567", "X-OMQ-Machine": self.machine,
                        "X-OMQ-Instance": "new", "Content-Type": "application/json"}
        self.clock = Mock(return_value=100.0)
        self.server = SimpleNamespace(server_port=4567, api=self.api, challenges=Challenges(self.clock))
        self.reply = {}

    def sign(self, route, method="GET", identity=None, challenge=None):
        name, verifier = identity or self.identity
        challenge = self.challenge = challenge or self.server.challenges.issue()
        self.expected = server_proof(verifier, name, challenge, "n" * 22)
        return authorization(verifier, name, challenge, "n" * 22, method, route)

    def invoke(self, route, payload=None, headers=None, raw=None, identity=None, parent=None):
        data = raw if raw is not None else json.dumps(payload).encode() if payload is not None else b""
        method = "POST" if data else "GET"
        head = {"Content-Length": str(len(data)), **self.headers,
                "Authorization": self.sign(route, method, identity), **(headers or {})}
        if parent:
            head[PARENT_HEADER] = parent(self.challenge)
        lines = [method + " " + route + " HTTP/1.1", *[k + ": " + v for k, v in head.items() if v is not None]]
        incoming = BytesIO(("\r\n".join(lines) + "\r\n\r\n").encode() + data)
        outgoing = bytearray()
        fake = Mock(makefile=Mock(return_value=incoming), sendall=outgoing.extend)
        Handler(fake, (LOOPBACK, 1253), self.server)
        header, result = bytes(outgoing).split(b"\r\n\r\n", 1)
        self.assertIn(b"Cache-Control: no-store", header)
        self.reply = dict(line.split(": ", 1) for line in header.decode().split("\r\n")[1:])
        return int(header.split()[1]), json.loads(result or b"{}")

    def test_request_pinning_host_content_type_length_and_json(self):
        self.assertEqual(self.invoke("/v1/health")[0], HTTPStatus.OK)
        self.assertEqual(self.invoke("/v1/health", headers={"Authorization": None})[0], HTTPStatus.FORBIDDEN)
        for headers in [{"Origin": "https://example.test"}, {"Host": "other:4567"}, {"X-OMQ-Machine": "bad"},
                        {"X-OMQ-Instance": "old"}, {"Authorization": "Bearer " + self.credentials["token"]}]:
            with self.subTest(headers=headers):
                self.assertIn(self.invoke("/v1/snapshot", headers=headers)[0], (403, 409))
        for headers in [{"Content-Length": "abc"}, {"Content-Type": "text/plain"},
                        {"Content-Length": str(REQUEST_LIMIT+1)}, {"Content-Length": None},
                        {"Transfer-Encoding": "chunked"}, {"Content-Length": "200"}]:
            self.assertEqual(self.invoke("/v1/jobs", {}, headers)[0], 400)
        for body in [b"invalid", b'{"a":1,"a":2}', b'{"x":NaN}', b"null", b"[]", b"\xff"]:
            with self.assertRaises(Fault):
                object_body(body)
            self.assertEqual(self.invoke("/v1/jobs", raw=body)[0], 400)
        self.assertEqual(self.invoke("/api/mode", {"mode": "shortest", "revision": 1}), (204, {}))
        self.assertEqual(self.invoke("/api/mode", {"mode": "bad", "revision": 2})[0], 400)
        self.assertEqual(self.invoke("/api/mode", {"mode": "priority", "revision": 1})[0], 409)
        self.assertEqual(self.invoke("/v1/backup", {"name":"db"})[0], 200)

    def test_errors_are_sanitized_and_access_logs_never_include_credentials(self):
        with patch.object(self.api, "request", side_effect=RuntimeError("secret")), patch("omq.httpd.sys.stderr"):
            code, result = self.invoke("/v1/snapshot")
        self.assertEqual(code, 503)
        self.assertNotIn("secret", str(result))
        with patch("omq.httpd.sys.stderr") as stream:
            Server.handle_error(self.server, None, None)
            self.assertNotIn("secret", str(stream.mock_calls))
        with self.assertRaises(Fault):
            authenticate_request(self.server, Mock(get_all=Mock(return_value=["a", "b"])), "GET", "/v1/jobs")

    def test_challenge_is_local_single_use_and_short_lived(self):
        code, body = self.invoke(CHALLENGE_PATH, headers={"Authorization": None, "X-OMQ-Machine": None})
        self.assertEqual(code, 200)
        self.assertRegex(body["challenge"], r"^[A-Za-z0-9_-]{22}$")
        self.assertNotIn(HEADER, self.reply)
        for headers in [{"Origin": "null"}, {"Host": "localhost:4567"}]:
            self.assertEqual(self.invoke(CHALLENGE_PATH, headers=headers)[0], 403)
        self.assertEqual(self.invoke("/v1/health")[0], 200)
        self.assertEqual(self.reply[HEADER], self.expected)
        used = body["challenge"]
        self.assertEqual(self.invoke("/v1/health", headers={"Authorization": self.sign("/v1/health", challenge=used)})[0],
                         200)
        self.assertEqual(self.invoke("/v1/health", headers={"Authorization": self.sign("/v1/health", challenge=used)})[0],
                         403)
        late = self.server.challenges.issue()
        self.clock.return_value += CHALLENGE_SECONDS + 1
        self.assertEqual(self.invoke("/v1/health", headers={"Authorization": self.sign("/v1/health", challenge=late)})[0],
                         403)
        self.assertNotIn(HEADER, self.reply)

    def test_only_a_proof_for_this_principal_request_and_challenge_authenticates(self):
        token = self.credentials["token"]
        forged = [{"Authorization": None}, {"Authorization": "Bearer " + token},
                  {"Authorization": self.sign("/v1/snapshot")}, {"Authorization": self.sign("/v1/health", "POST")},
                  {"Authorization": self.sign("/v1/health", identity=("owner", digest("guess")))},
                  {"Authorization": self.sign("/v1/health", identity=("nobody", self.identity[1]))},
                  {"Authorization": self.sign("/v1/health", identity=("panel", self.identity[1]))}]
        for headers in forged:
            with self.subTest(headers=headers):
                self.assertEqual(self.invoke("/v1/health", headers=headers), (403, {"error": "Credentials required"})
                                 if not str(headers["Authorization"]).startswith("OMQ-Proof") else
                                 (403, {"error": "Invalid credentials"}))
                self.assertNotIn(HEADER, self.reply)
        # A reply after authentication proves the verifier back, also for a refusal or a stale instance.
        self.assertEqual(self.invoke("/api/mode", {"mode": "bad", "revision": 1})[0], 400)
        self.assertEqual(self.reply[HEADER], self.expected)
        self.assertEqual(self.invoke("/v1/snapshot", headers={"X-OMQ-Instance": "old"})[0], 409)
        self.assertEqual(self.reply[HEADER], self.expected)

    def test_issued_agents_and_job_channels_prove_their_own_verifiers(self):
        self.invoke("/v1/agents", dict(name="worker_one", project="local"))
        agent = ("worker_one", digest(read(self.home / "worker_one.json")["token"]))
        self.assertEqual(self.invoke("/v1/health", identity=agent)[0], 200)
        self.assertEqual(self.invoke("/v1/revoke", {"name": "worker_one"})[0], 200)
        self.assertEqual(self.invoke("/v1/health", identity=agent)[0], 403)
        self.assertEqual(self.invoke("/v1/agents", dict(name=LEASE, project="local"))[0], 409)
        self.invoke("/v1/jobs", request())
        self.engine.step()
        lease = (LEASE, digest(self.engine.launch.call_args.args[0]["token"]))
        start = dict(generation=1, pid=42, born=100)
        self.assertEqual(self.invoke("/v1/jobs/1/start", start, identity=lease), (200, {"action": "run"}))
        self.assertEqual(self.reply[HEADER], self.expected)
        for route, body in [("/v1/jobs/1", None), ("/v1/jobs/1/cancel", {}), ("/v1/jobs/2/start", start),
                            ("/v1/jobs/1/start", None)]:
            with self.subTest(route=route):
                self.assertEqual(self.invoke(route, body, identity=lease)[0], 403)
        # The lease verifier authenticates nothing outside the job channel, and a principal no job channel.
        self.assertEqual(self.invoke("/v1/jobs/1/heartbeat", dict(generation=1, serial=1))[0], 403)

    def test_a_nested_submission_proves_its_parent_scope_for_this_exchange_only(self):
        self.invoke("/v1/jobs", request(cores=2))
        self.engine.step()
        token = self.engine.launch.call_args.args[0]["token"]
        here = dict(generation=1, pid=os.getpid(), born=psutil.Process().create_time())
        self.assertEqual(self.invoke("/v1/jobs/1/start", here, identity=(LEASE, digest(token)))[0], 200)
        link = dict(ticket=1, generation=1)

        def child(key, ticket=1, generation=1, route="/v1/jobs", identity="owner"):
            return lambda challenge: parent_proof(digest(key), identity, challenge, "n" * 22, "POST", route,
                                                  ticket, generation)

        def body(name):
            return request(name, client_pid=os.getpid(), parent=link)
        for forged in [None, child(token), child("guess"), child(scope(token), ticket=2), child(scope(token), generation=2),
                       child(scope(token), route="/v1/jobs?x=1"), child(scope(token), identity="agent"),
                       lambda challenge: "not a proof"]:
            with self.subTest(forged=forged):
                self.assertEqual(self.invoke("/v1/jobs", body("forged"), parent=forged)[0], 403)
        self.assertEqual(self.invoke("/v1/jobs", request("plain", client_pid=os.getpid(),
                                                         parent=dict(link, handle=scope(token))))[0], 400)
        code, row = self.invoke("/v1/jobs", body("child"), parent=child(scope(token)))
        self.assertEqual((code, row["parent"]), (200, 1))
        self.assertEqual(self.reply[HEADER], self.expected)
        # A proof seen on the wire is bound to its spent challenge and cannot nest another request.
        seen = child(scope(token))(self.challenge)
        self.assertEqual(self.invoke("/v1/jobs", body("again"), parent=lambda challenge: seen)[0], 403)

    def test_authenticated_mcp_on_one_listener_with_no_sse(self):
        body = {"jsonrpc":"2.0","id":4,"method":"ping"}
        headers = {"Accept":"application/json, text/event-stream", "MCP-Protocol-Version":"2025-11-25",
                   "X-OMQ-Machine":None,"X-OMQ-Instance":None}
        self.assertEqual(self.invoke("/mcp",body,headers),(200, dict(jsonrpc="2.0", id=4, result={})))
        self.assertEqual(self.invoke("/mcp",headers=headers)[0],405)
        self.assertEqual(self.invoke("/mcp",body,dict(headers,Origin="null"))[0],403)
        self.assertEqual(self.invoke("/mcp",body,dict(headers,Accept="text/plain"))[0],406)
        self.assertEqual(self.invoke("/mcp",body,{**headers,"MCP-Protocol-Version":"unknown"})[0],400)
        self.assertEqual(self.invoke("/mcp",dict(jsonrpc="2.0",method="notifications/initialized"),headers),(202,{}))

    def test_server_lifecycle_and_saved_random_port(self):
        with patch("omq.httpd.ThreadingHTTPServer.__init__", return_value=None) as base:
            self.assertIsInstance(Server((LOOPBACK, 0), Handler).challenges, Challenges)
            base.assert_called_once_with((LOOPBACK, 0), Handler)
        self.assertEqual(binding(self.home, self.engine.config), (LOOPBACK, 0))
        cfg = dict(self.engine.config, port=4000)
        self.assertEqual(binding(self.home, cfg), (LOOPBACK, 4000))
        with patch("omq.httpd.Server") as server_type, patch("omq.httpd.sys.stdout"):
            server = server_type.return_value.__enter__.return_value
            server.server_port = 4567
            serve(self.home)
            server.serve_forever.assert_called_once()
            self.assertEqual(binding(self.home, self.engine.config), (LOOPBACK, 4567))
            self.assertNotIn("token", read(self.home / "runtime.json"))
        private_write(self.home / "runtime.json", {"machine":"other", "port": 4567})
        with self.assertRaises(Fault):
            binding(self.home, self.engine.config)

    def test_a_scheduler_that_fails_stops_the_service_with_its_error(self):
        engine, alerts, stopped = Mock(), Mock(), Event()
        engine.step.side_effect = [None, OSError("Disk full")]
        with patch("omq.httpd.POLL_SECONDS", 0), self.assertRaisesRegex(OSError, "Disk full"):
            with Scheduler(engine, alerts, stopped.set):
                self.assertTrue(stopped.wait(TIMEOUT))
        self.assertEqual(engine.step.call_count, 2)
        engine.waits.tick.assert_called_once_with()
        alerts.poll.assert_called_once_with()

    def test_the_scheduler_ends_with_the_listener(self):
        engine, decided = Mock(), Event()
        engine.step.side_effect = decided.set
        with patch("omq.httpd.POLL_SECONDS", 0), Scheduler(engine, Mock(), Mock()) as scheduler:
            self.assertTrue(decided.wait(TIMEOUT))
        self.assertFalse(scheduler.thread.is_alive())

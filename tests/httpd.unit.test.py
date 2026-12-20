from io import BytesIO
from unittest import TestCase
from unittest.mock import patch, Mock
from http import HTTPStatus
from types import SimpleNamespace
import json

from omq import LOOPBACK, REQUEST_LIMIT, Fault
from omq.config import read, private_write
from omq.httpd import Handler, Server, serve, object_body, binding, authenticate_request
from omq.api import Api
from support import service


class HTTP(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.api = Api(self.engine, "new")
        self.machine = self.engine.config["machine"]
        self.home = self.engine.home
        self.credentials = read(self.home / "owner.json")
        self.headers = {"Host": LOOPBACK + ":4567", "X-OMQ-Machine": self.machine,
                        "X-OMQ-Instance": "new", "Authorization": "Bearer " + self.credentials["token"],
                        "Content-Type": "application/json"}
        self.server = SimpleNamespace(server_port=4567, api=self.api)

    def invoke(self, route, payload=None, headers=None, raw=None):
        data = raw if raw is not None else json.dumps(payload).encode() if payload is not None else b""
        method = "POST" if data else "GET"
        head = {"Content-Length": str(len(data)), **self.headers, **(headers or {})}
        lines = [method + " " + route + " HTTP/1.1", *[k + ": " + v for k, v in head.items() if v is not None]]
        incoming = BytesIO(("\r\n".join(lines) + "\r\n\r\n").encode() + data)
        outgoing = bytearray()
        fake = Mock(makefile=Mock(return_value=incoming), sendall=outgoing.extend)
        Handler(fake, (LOOPBACK, 1253), self.server)
        header, result = bytes(outgoing).split(b"\r\n\r\n", 1)
        self.assertIn(b"Cache-Control: no-store", header)
        return int(header.split()[1]), json.loads(result or b"{}")

    def test_request_pinning_host_content_type_length_and_json(self):
        self.assertEqual(self.invoke("/v1/health")[0], HTTPStatus.OK)
        self.assertEqual(self.invoke("/v1/health", headers={"Authorization": None})[0], HTTPStatus.FORBIDDEN)
        for headers in [{"Origin": "https://example.test"}, {"Host": "other:4567"}, {"X-OMQ-Machine": "bad"},
                        {"X-OMQ-Instance": "old"}, {"Authorization": "Bearer unknown"}]:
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
            authenticate_request(self.server, Mock(get_all=Mock(return_value=["a", "b"])), "/v1/jobs")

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
        self.server.api = Mock()
        self.server.alerts = Mock()
        with patch("omq.httpd.time.monotonic", side_effect=[100, 100.01, 101]):
            Server.service_actions(self.server)
            Server.service_actions(self.server)
            self.server.api.engine.step.assert_called_once()
            Server.service_actions(self.server)
        self.assertEqual(self.server.api.engine.step.call_count, 2)
        self.assertEqual(self.server.alerts.poll.call_count, 2)

from unittest import TestCase
from unittest.mock import patch, Mock
from http import HTTPStatus

from omq.client import request, call, supervisor
from omq import Fault, LOOPBACK
from omq.config import private_write
from support import host


class Transport(TestCase):
    def test_only_local_authenticated_json_and_no_redirects(self):
        info = dict(port=41234, machine="aaa", instance="bbb", token="secret")
        stream = Mock(status=HTTPStatus.OK)
        stream.read.return_value = b'{"ok":true}'
        with patch("omq.client.HTTPConnection") as connector:
            client = connector.return_value
            client.getresponse.return_value = stream
            self.assertTrue(request(info, "/v1/health")["ok"])
            self.assertEqual(connector.call_args.args, (LOOPBACK, 41234))
            self.assertEqual(client.request.call_args.args[:2], ("GET", "/v1/health"))
            self.assertEqual(client.request.call_args.kwargs["headers"]["Authorization"], "Bearer secret")
            stream.status = HTTPStatus.NO_CONTENT
            stream.read.return_value = b""
            self.assertEqual(request(info, "/v1/mode", {}), {})
            self.assertEqual(client.request.call_args.args[0], "POST")
            stream.status = HTTPStatus.TEMPORARY_REDIRECT
            with self.assertRaises(Fault):
                request(info, "/v1/health")
            stream.status = HTTPStatus.OK
            stream.read.return_value = b"bad"
            with self.assertRaises(Fault):
                request(info, "/v1/jobs")
            self.assertEqual(client.close.call_count, 4)

    def test_cli_and_runner_use_different_credentials(self):
        home, config = host(self)
        runtime = dict(machine=config["machine"], instance="one", port=12345)
        private_write(home / "runtime.json", runtime)
        with patch("omq.client.request", return_value={"action": "run"}) as send:
            call(home, "owner", "/v1/snapshot")
            self.assertEqual(send.call_args.args[0]["machine"], config["machine"])
            task = dict(machine=config["machine"], ticket=7, generation=2, token="runner")
            self.assertEqual(supervisor(home, task, "heartbeat", serial=4), "run")
            self.assertEqual(send.call_args.args[0]["token"], "runner")
            self.assertEqual(send.call_args.args[1], "/v1/jobs/7/heartbeat")
            with self.assertRaises(Fault):
                supervisor(home, dict(task, machine="other"), "start")

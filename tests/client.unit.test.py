from unittest import TestCase
from unittest.mock import patch, Mock
from http import HTTPStatus

from omq.client import request, call, supervisor
from omq import Fault, LOOPBACK, digest
from omq.proofs import CHALLENGE_PATH, HEADER, PARENT_HEADER, client_proof, parent_proof, parse, server_proof
from omq.config import private_write
from support import host


class Transport(TestCase):
    def setUp(self):
        self.info = dict(port=41234, machine="aaa", instance="bbb", id="owner", verifier=digest("secret"))
        patcher = patch("omq.client.HTTPConnection")
        self.connector = patcher.start()
        self.addCleanup(patcher.stop)
        self.offers = Mock(status=HTTPStatus.OK)
        self.offers.read.return_value = b'{"challenge":"' + b"c" * 22 + b'"}'
        self.stream = Mock(status=HTTPStatus.OK)
        self.stream.read.return_value = b'{"ok":true}'
        self.stream.getheader.side_effect = lambda name: self.answer(name)
        self.connector.return_value.getresponse.side_effect = lambda: (
            self.offers if self.connector.return_value.request.call_args.args[1] == CHALLENGE_PATH else self.stream)

    def sent(self):
        return self.connector.return_value.request.call_args

    def answer(self, name):
        _, challenge, nonce, _ = parse(self.sent().kwargs["headers"]["Authorization"])
        return server_proof(self.info["verifier"], "owner", challenge, nonce) if name == HEADER else None

    def test_only_local_proved_json_and_no_redirects(self):
        client = self.connector.return_value
        self.assertTrue(request(self.info, "/v1/health")["ok"])
        self.assertEqual(self.connector.call_args.args, (LOOPBACK, 41234))
        self.assertEqual(client.request.call_args_list[0].args, ("GET", CHALLENGE_PATH))
        self.assertEqual(self.sent().args[:2], ("GET", "/v1/health"))
        headers = self.sent().kwargs["headers"]
        identity, challenge, nonce, proof = parse(headers["Authorization"])
        self.assertEqual((identity, challenge), ("owner", "c" * 22))
        self.assertEqual(proof, client_proof(self.info["verifier"], "owner", challenge, nonce, "GET", "/v1/health"))
        self.assertNotIn("secret", str(client.request.call_args_list))
        self.assertNotIn(self.info["verifier"], str(client.request.call_args_list))
        self.stream.status = HTTPStatus.NO_CONTENT
        self.stream.read.return_value = b""
        self.assertEqual(request(self.info, "/v1/mode", {}), {})
        self.assertEqual(self.sent().args[0], "POST")
        self.stream.status = HTTPStatus.TEMPORARY_REDIRECT
        with self.assertRaises(Fault):
            request(self.info, "/v1/health")
        self.stream.status = HTTPStatus.OK
        self.stream.read.return_value = b"bad"
        with self.assertRaises(Fault):
            request(self.info, "/v1/jobs")
        self.assertEqual(client.close.call_count, 8)

    def test_a_nested_submission_proves_the_parent_scope_on_the_same_exchange(self):
        body = dict(key="child", parent=dict(ticket=3, generation=2))
        self.assertTrue(request(self.info, "/v1/jobs", body, digest("scope"))["ok"])
        headers = self.sent().kwargs["headers"]
        _, challenge, nonce, _ = parse(headers["Authorization"])
        self.assertEqual(headers[PARENT_HEADER], parent_proof(digest("scope"), "owner", challenge, nonce, "POST",
                                                              "/v1/jobs", 3, 2))
        self.assertNotIn("scope", str(self.connector.return_value.request.call_args_list))
        self.assertNotIn(digest("scope"), str(self.connector.return_value.request.call_args_list))
        request(self.info, "/v1/jobs", body)
        self.assertNotIn(PARENT_HEADER, self.sent().kwargs["headers"])

    def test_a_listener_that_cannot_prove_the_verifier_is_not_believed(self):
        self.stream.getheader.side_effect = lambda name: "0" * 64
        with self.assertRaisesRegex(Fault, "did not prove"):
            request(self.info, "/v1/health")
        self.stream.getheader.side_effect = lambda name: None
        with self.assertRaisesRegex(Fault, "did not prove"):
            request(self.info, "/v1/health")
        for status, body in [(HTTPStatus.OK, b'{"challenge":"../x"}'), (HTTPStatus.OK, b"[]"), (HTTPStatus.OK, b"bad"),
                             (HTTPStatus.OK, b'{"challenge":"' + b"c" * 200 + b'"}'),
                             (HTTPStatus.NOT_FOUND, b'{"challenge":"' + b"c" * 22 + b'"}')]:
            with self.subTest(body=body):
                self.offers.status = status
                self.offers.read.return_value = body
                with self.assertRaisesRegex(Fault, "did not prove"):
                    request(self.info, "/v1/health")
                self.assertEqual(self.sent().args[1], CHALLENGE_PATH)

    def test_cli_and_runner_use_different_credentials(self):
        home, config = host(self)
        runtime = dict(machine=config["machine"], instance="one", port=12345)
        private_write(home / "runtime.json", runtime)
        with patch("omq.client.request", return_value={"action": "run"}) as send:
            call(home, "owner", "/v1/snapshot")
            self.assertEqual(send.call_args.args[0]["machine"], config["machine"])
            task = dict(machine=config["machine"], ticket=7, generation=2, token="runner")
            self.assertEqual(supervisor(home, task, "heartbeat", serial=4), "run")
            self.assertEqual(send.call_args.args[0]["id"], "lease")
            self.assertEqual(send.call_args.args[0]["verifier"], digest("runner"))
            self.assertNotIn("token", send.call_args.args[0])
            self.assertEqual(send.call_args.args[1], "/v1/jobs/7/heartbeat")
            with self.assertRaises(Fault):
                supervisor(home, dict(task, machine="other"), "start")

from unittest import TestCase
from unittest.mock import patch, Mock
from http import HTTPStatus

from omq.client import MAX_PAUSE, Watch, request, call, supervisor
from omq import CONFLICT, POLL_SECONDS, TIMEOUT, Fault, LOOPBACK, digest
from omq.waits import HOLD_SECONDS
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

    def test_a_held_read_allows_the_hold_on_top_of_the_transport_timeout(self):
        request(self.info, "/v1/jobs/1?wait=5", hold=5)
        self.assertEqual(self.connector.call_args.kwargs["timeout"], TIMEOUT + 5)
        request(self.info, "/v1/health")
        self.assertEqual(self.connector.call_args.kwargs["timeout"], TIMEOUT)


class Watching(TestCase):
    def watch(self, *replies):
        self.send = Mock(side_effect=replies)
        self.pause = Mock()
        self.ticks = iter(range(0, 1000, HOLD_SECONDS))
        self.draw = Mock(randint=Mock(side_effect=lambda low, high: high), uniform=Mock(side_effect=lambda low, high: high))
        return Watch(self.send, self.pause, Mock(side_effect=lambda: next(self.ticks)), self.draw)

    def test_holds_and_pauses_are_drawn_so_clients_do_not_wake_in_step(self):
        watch = Watch(Mock(return_value={}), Mock())
        holds = set()
        for _ in range(50):
            watch.read("/v1/jobs/3", version=1)
            holds.add(watch.send.call_args.kwargs["hold"])
            watch.elapsed = 0
            watch.moved()
            watch.idle()
        self.assertGreater(len(holds), 1)
        self.assertTrue(all(HOLD_SECONDS // 2 <= hold <= HOLD_SECONDS for hold in holds))
        pauses = {c.args[0] for c in watch.pause.call_args_list}
        self.assertGreater(len(pauses), 1)
        self.assertTrue(all(POLL_SECONDS / 2 <= pause <= POLL_SECONDS for pause in pauses))

    def test_the_daemon_holds_the_read_so_the_client_never_pauses(self):
        watch = self.watch({"version": 1}, {"data": ""})
        self.assertEqual(watch.read("/v1/jobs/3", version=0), {"version": 1})
        self.send.assert_called_with(f"/v1/jobs/3?version=0&wait={HOLD_SECONDS}", hold=HOLD_SECONDS)
        watch.read("/v1/jobs/3/logs?offset=5")
        self.send.assert_called_with(f"/v1/jobs/3/logs?offset=5&wait={HOLD_SECONDS}", hold=HOLD_SECONDS)
        watch.idle()
        self.pause.assert_not_called()

    def test_an_older_daemon_refuses_the_hold_and_is_polled_with_backoff(self):
        watch = self.watch(Fault("Invalid object or unknown fields"), {"version": 1}, *[{"version": 1}] * 6)
        watch.clock = Mock(return_value=0)
        self.assertEqual(watch.read("/v1/jobs/3", version=1), {"version": 1})
        self.send.assert_called_with("/v1/jobs/3")
        for _ in range(6):
            watch.read("/v1/jobs/3", version=1)
            watch.idle()
        self.send.assert_called_with("/v1/jobs/3")
        pauses = [c.args[0] for c in self.pause.call_args_list]
        self.assertEqual(self.draw.uniform.call_args_list[0].args, (POLL_SECONDS / 2, POLL_SECONDS))
        self.assertEqual(pauses[:2], [POLL_SECONDS, 2 * POLL_SECONDS])
        self.assertEqual(pauses[-1], MAX_PAUSE)
        watch.moved()
        watch.idle()
        self.assertEqual(self.pause.call_args.args[0], POLL_SECONDS)

    def test_other_refusals_are_not_mistaken_for_an_older_daemon(self):
        watch = self.watch(Fault("Stale machine or instance", CONFLICT))
        with self.assertRaises(Fault):
            watch.read("/v1/jobs/3", version=1)
        self.assertEqual(watch.hold, HOLD_SECONDS)

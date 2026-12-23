from io import BytesIO
from unittest import TestCase
from unittest.mock import Mock, patch
from types import SimpleNamespace
import json

from omq import EXIT_FAILURE, Fault, LEASE_SECONDS
from omq.runner import (command, child_env, files, supervise, follow, launch_runner, log_size, pulse,
                        artifacts, log_page, receipt_file, gate)
from omq.leases import receipt
from support import host, request, job


class Runner(TestCase):
    def setUp(self):
        from contextlib import nullcontext
        containment = patch("omq.runner.contain", side_effect=lambda *args: nullcontext())
        containment.start()
        self.addCleanup(containment.stop)
        self.home, self.config = host(self)
        self.task = dict(ticket=1, generation=1, home=str(self.home), token="t", project="local",
                         payload=request(), principal="owner")
        self.child = Mock(pid=73)
        self.child.stdin = BytesIO()
        self.child.poll.return_value = 0

    def test_argv_environment_and_missing_command(self):
        env = child_env(self.task, {"PATH": "/bin", "OMQ_OLD": "no", "GH_TOKEN": "private"})
        self.assertNotIn("GH_TOKEN", env)
        self.assertNotIn("OMQ_OLD", env)
        self.assertEqual(env["OMQ_PARENT_TICKET"], "1")
        self.assertNotEqual(env["OMQ_PARENT_HANDLE"], "t")
        self.assertEqual(env["MSBUILDDISABLENODEREUSE"], "1")
        reuse = dict(self.task, payload=dict(self.task["payload"], env=dict(MSBUILDDISABLENODEREUSE="0")))
        self.assertEqual(child_env(reuse, {"MSBUILDDISABLENODEREUSE": "0"})["MSBUILDDISABLENODEREUSE"], "1")
        with patch("omq.runner.os.chdir"), patch("omq.runner.os.execvpe", side_effect=OSError), \
                patch("omq.runner.sys.stderr"):
            self.assertEqual(command(BytesIO()), EXIT_FAILURE)
            self.assertEqual(command(BytesIO(json.dumps(self.task["payload"]).encode()), False), EXIT_FAILURE)
        with patch("omq.runner.spawn", return_value=self.child):
            self.assertEqual(launch_runner(self.task), self.child)

    def test_start_ack_precedes_execution_and_rejection_leaves_pipe_empty(self):
        with patch("omq.runner.psutil.Process") as proc:
            proc.return_value.create_time.return_value = 1
            allow = Mock(return_value="run")
            self.assertTrue(gate(self.child, self.home, self.task, allow))
            self.assertNotIn(b'"token"', self.child.stdin.getvalue())
            self.child.stdin = BytesIO()
            self.assertFalse(gate(self.child, self.home, self.task, Mock(return_value="stop")))
            self.assertEqual(self.child.stdin.getvalue(), b"")
            self.assertFalse(gate(self.child, self.home, self.task, Mock(side_effect=Fault("lost"))))

    def test_interactive_terminal_is_activated_only_after_gate(self):
        body = json.dumps(dict(self.task["payload"], console=22)).encode()
        with patch("omq.runner.os.chdir"), patch("omq.runner.activate") as activate, \
             patch("omq.runner.os.execvpe",side_effect=SystemExit), patch("omq.runner.run_windows",return_value=9):
            with self.assertRaises(SystemExit):
                command(BytesIO(body),False)
            activate.assert_called_once_with(22)
            self.assertEqual(command(BytesIO(body),True),9)

    def test_light_work_lowers_its_own_priority_before_the_command_starts(self):
        light = json.dumps(dict(self.task["payload"], light=True)).encode()
        with patch("omq.runner.os.chdir"), patch("omq.runner.background") as lower, \
                patch("omq.runner.run_windows", return_value=0):
            self.assertEqual(command(BytesIO(light), True), 0)
            lower.assert_called_once_with(True)
            self.assertEqual(command(BytesIO(json.dumps(self.task["payload"]).encode()), True), 0)
            lower.assert_called_once()
        with patch("omq.runner.psutil.Process") as proc:
            proc.return_value.create_time.return_value = 1
            self.assertTrue(gate(self.child, self.home, dict(self.task, light=True), Mock(return_value="run")))
            self.assertTrue(json.loads(self.child.stdin.getvalue())["light"])

    def test_writes_receipt_even_if_completion_not_acknowledged(self):
        self.child.wait.return_value = 7
        with patch("omq.runner.pump"), patch("omq.runner.spawn", return_value=self.child), patch("omq.runner.gate", return_value=True), \
                patch("omq.runner.follow", return_value=None) as watch, patch("omq.runner.supervisor", side_effect=OSError):
            supervise(self.task)
            watch.assert_called_once()
            result = json.loads(receipt_file(self.home, 1, 1).read_text())
            self.assertEqual(result, receipt("t", 1, 7, result["ended_at"]))
            self.assertTrue(self.child.stdin.closed)
        self.child.stdin = BytesIO()
        with patch("omq.runner.spawn", return_value=self.child), patch("omq.runner.gate", return_value=False), \
                patch("omq.runner.follow") as watch:
            supervise(self.task)
            watch.assert_not_called()
        with patch("omq.runner.spawn", side_effect=OSError), patch("omq.runner.supervisor"):
            supervise(dict(self.task, ticket=2))
            self.assertTrue(receipt_file(self.home, 2, 1).exists())

    def test_fence_lost_heartbeats_and_confirm_exits(self):
        ack = Mock(return_value="run")
        self.assertEqual(pulse(self.home, self.task, 1, 5, ack), (5, True))
        ack.return_value = "stop"
        self.assertEqual(pulse(self.home, self.task, 2, 7, ack), (7, False))
        ack.side_effect = OSError()
        self.assertEqual(pulse(self.home, self.task, 3, 10, ack), (None, True))
        member = Mock()
        with patch("omq.runner.psutil.Process") as process, patch("omq.runner.supervised",
                   side_effect=[[member], [member], []]), patch("omq.runner.pulse", return_value=(None, True)):
            process.return_value.create_time.return_value = 88
            reason = follow(self.child, self.home, self.task,
                            SimpleNamespace(monotonic=Mock(side_effect=[1, 2, LEASE_SECONDS + 4]), sleep=Mock()))
            self.assertEqual(reason, "lease_lost")
            member.kill.assert_called_once()

    def test_ack_and_wait_for_short_commands(self):
        self.child.poll.return_value = None
        with patch("omq.runner.psutil.Process"), patch("omq.runner.supervised",
                   side_effect=[[Mock()], []]), patch("omq.runner.pulse", return_value=(2, True)):
            self.assertIsNone(follow(self.child, self.home, self.task,
                              SimpleNamespace(monotonic=Mock(side_effect=[1, 2]), sleep=Mock())))
            self.child.wait.assert_called_once()

    def test_log_cursor_across_attempts_and_private_files(self):
        p = artifacts(self.home)
        p.mkdir(exist_ok=True)
        for i in range(1, 3):
            files(self.home, 1, i).write_bytes(bytes([65+i])*4)
        self.assertEqual(log_page(self.home, job(1, attempt=2), 3, 4), b"BCCC")
        self.assertEqual(log_page(self.home, job(1, attempt=3), 9, 5), b"")
        self.assertEqual(log_page(self.home, job(1, attempt=1), 0, 3), b"BBB")
        self.assertEqual((log_size(self.home, job(1, attempt=3)), log_size(self.home, job(1, attempt=0))), (8, 0))

    def test_denied_pty_has_no_ordinary_output_pipe(self):
        self.child.stdout = None
        self.child.wait.return_value = EXIT_FAILURE
        with patch("omq.runner.spawn",return_value=self.child),patch("omq.runner.gate",return_value=False), \
             patch("omq.runner.supervisor"):
            supervise(self.task)
        self.child.wait.assert_called_once()

    def test_windows_job_stays_active_after_its_bootstrap_terminates(self):
        supervisor = Mock(active=Mock(side_effect=[True,False]))
        with patch("omq.runner.psutil.Process"), patch("omq.runner.supervised",return_value=[]), \
             patch("omq.runner.pulse",return_value=(8,False)):
            self.assertIsNone(follow(self.child,self.home,self.task,Mock(monotonic=Mock(return_value=8)),supervisor))
            supervisor.terminate.assert_called_once()

    def test_unsupported_containment_never_runs_the_unprotected_command(self):
        from omq.runner import _execute
        self.child.wait.return_value=125
        with patch("omq.runner.spawn",return_value=self.child), \
             patch("omq.runner.contain",side_effect=Fault("cannot assign")),patch("omq.runner.gate") as allow:
            self.assertEqual(_execute(self.home,self.task,SimpleNamespace(publisher=None,options={},transferred=Mock()),Mock()),(125,None))
            self.assertTrue(self.child.stdin.closed)
            allow.assert_not_called()

    def test_remove_all_expired_attempts_only(self):
        from omq.runner import discard
        artifacts(self.home).mkdir()
        for attempt in (1,2):
            files(self.home,1,attempt).write_bytes(b"x")
            receipt_file(self.home,1,attempt).write_text("{}")
        files(self.home,2,1).write_bytes(b"keep")
        discard(self.home,job(1,attempt=2))
        discard(self.home,job(1,attempt=2))
        self.assertEqual(list(artifacts(self.home).iterdir()),[files(self.home,2,1)])

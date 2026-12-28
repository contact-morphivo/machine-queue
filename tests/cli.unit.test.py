from base64 import b64encode
from contextlib import redirect_stderr
from io import BytesIO, StringIO
import json
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch, Mock

from omq import EXIT_FAILURE, Fault, digest
from omq.cli import main, parser, submit_body, follow, dispatch, display, exit_status, bridge, nesting
from support import host


class CommandLine(TestCase):
    def setUp(self):
        self.home, _ = host(self)
        self.p = parser({})
        self.out = StringIO()
        self.out.buffer = BytesIO()
        self.err = StringIO()

    def args(self, *args):
        return self.p.parse_args(["--home", str(self.home), *args])

    def test_agent_supplies_human_text_separately_from_the_executable(self):
        with self.assertRaisesRegex(Fault, "--estimate"):
            submit_body(self.args("run", "--recipe", "report"), {"ORCA_AGENT_SESSION_ID": "worker"})
        command = ("--client", "worker", "run")
        summary = ("--name", "Check totals", "--description", "Compare two reports.")
        for flags in (summary[:2], summary[2:]):
            with self.assertRaisesRegex(Fault, "--name.*--description"):
                submit_body(self.args(*command, *flags, "--recipe", "report"), {})
        with self.assertRaisesRegex(Fault, "--estimate"):
            submit_body(self.args(*command, *summary, "--", "compare"), {})
        body = submit_body(self.args(*command, *summary, "--estimate", "55", "--", "compare"), {})
        self.assertEqual(body["estimate"], 55)
        self.assertEqual((body["name"], body["description"], body["argv"]),
                         ("Check totals", "Compare two reports.", ["compare"]))

    def test_window_and_invitation_are_distinct_options(self):
        for name, other in (("window", "manual"), ("manual", "window")):
            body = submit_body(self.args("run", "--" + name, "--", "open"), {})
            self.assertTrue(body[name])
            self.assertNotIn(other, body)

    def test_light_and_exclusive_reason_options_reach_the_body_and_a_refusal_is_explained(self):
        body = submit_body(self.args("run", "--light", "--exclusive-reason", "Needs the idle GPU.", "--", "probe"), {})
        self.assertEqual((body["light"], body["exclusive_reason"]), (True, "Needs the idle GPU."))
        self.assertNotIn("exclusive", body)
        self.assertNotIn("light", submit_body(self.args("run", "--", "probe"), {}))
        send = Mock(return_value=dict(ticket=8, light_declined="Light work needs an estimate of at most 300 seconds"))
        self.assertEqual(dispatch(self.args("run", "--detach", "--light", "--", "ls"), send, self.out, self.err, {}), 0)
        self.assertEqual(self.out.getvalue(), "8\n")
        self.assertIn("not light: Light work needs an estimate", self.err.getvalue())
        self.assertIn("ordinary work", self.err.getvalue())

    def test_submit_frozen_argv_and_environment(self):
        opts = self.args("run", "--estimate", "34", "--env", "MY_VALUE", "--after", "1",
                         "--exclusive", "--gpu", "--mem", "5", "--review", "Look?", "--impact", "Gate",
                         "--", "/bin/test", "two words", "$special")
        spec = submit_body(opts, {"MY_VALUE": "x", "SECRET": "y"})
        self.assertEqual(spec["argv"], ["/bin/test", "two words", "$special"])
        self.assertEqual(spec["name"], "test")
        self.assertEqual(spec["env"], {"MY_VALUE":"x"})
        self.assertEqual(spec["review"]["impact"], "Gate")
        self.assertEqual(spec["estimate"], 34)
        self.assertEqual(spec["depends"], [1])
        self.assertTrue(spec["exclusive"])
        self.assertEqual((spec["gpu_slots"], spec["mem_gb"]), (1, 5))
        self.assertTrue(Path(spec["cwd"]).is_absolute())
        for args in [[], ["--review","Q","--","ls"], ["--env","ABSENT","--","ls"],
                     ["--recipe", "build", "--","ls"], ["--impact","reason","--","ls"]]:
            with self.assertRaises(Fault):
                submit_body(self.args("run", *args), {})
        recipe = self.args("run", "--recipe", "build", "--dispatch", "ctx_one", "--priority", "2",
                           "--name", "Build package", "--description", "Prepare a test build.", "--estimate", "55")
        body = submit_body(recipe, dict(OMQ_PARENT_TICKET="1", OMQ_PARENT_HANDLE="scoped",
                                        OMQ_PARENT_GENERATION="2", OMQ_PROJECT="myProject"))
        self.assertNotIn("argv", body)
        self.assertEqual(body["parent"], dict(ticket=1, generation=2))
        self.assertNotIn("scoped", str(body))
        self.assertEqual(nesting(dict(OMQ_PARENT_TICKET="1", OMQ_PARENT_HANDLE="scoped")), dict(parent=digest("scoped")))
        self.assertEqual(nesting({}), {})
        self.assertEqual(body["project"], "myProject")
        self.assertTrue(body["client_pid"])

    def test_foreground_logs_and_wait_on_a_fake_clock(self):
        data = b64encode(b"hello").decode()
        pages = [dict(offset=5, data=data, finished=False), dict(offset=5, data="", finished=False),
                 dict(offset=5, data="", finished=True), dict(outcome="failed", exit_code=7)]
        get = Mock(side_effect=pages)
        timer = Mock()
        self.assertEqual(follow(get, 1, self.out, "run", timer), 7)
        self.assertEqual(self.out.buffer.getvalue(), b"hello")
        timer.assert_called_once()
        read = Mock(side_effect=[dict(data=data, offset=5, finished=True), dict(data="", offset=5, finished=True)])
        self.assertEqual(follow(read, 1, self.out, "logs", timer), 0)
        self.assertNotIn("wait=", read.call_args.args[0])
        state = Mock(side_effect=[dict(state="running", version=3), dict(state="running", version=3),
                                  dict(state="running", version=4), dict(outcome="succeeded", exit_code=0)])
        self.assertEqual(follow(state, 1, self.out, "wait", timer), 0)
        self.assertEqual(json.loads(self.out.getvalue())["outcome"], "succeeded")
        cursors = [c.args[0] for c in state.call_args_list]
        self.assertEqual([c.partition("&")[0] for c in cursors], ["/v1/jobs/1?version=" + v for v in "0334"])
        self.assertEqual(timer.call_count, 2)
        self.assertEqual(exit_status(dict(outcome="cancelled", exit_code=0)), EXIT_FAILURE)
        stopped = Mock(return_value=dict(outcome="failed", exit_code=EXIT_FAILURE, light_stopped="Held too much RAM"))
        with redirect_stderr(StringIO()) as said:
            self.assertEqual(follow(stopped, 1, self.out, "wait", timer), EXIT_FAILURE)
        self.assertEqual(said.getvalue(), "omq: stopped: Held too much RAM\n")
        self.assertEqual(exit_status(dict(outcome="cancelled", exit_code=-9)), EXIT_FAILURE)
        self.assertEqual(exit_status(dict(outcome="unconfirmed", exit_code=None)), EXIT_FAILURE)
        self.assertEqual(exit_status(dict(outcome="failed", exit_code=-9)), 137)

    def test_uncertainty_in_submission_live_edit_and_machine_preferences(self):
        opts = self.args("run", "--estimate", "120", "--uncertainty", "30%", "--", "build")
        self.assertEqual(submit_body(opts, {})["uncertainty"], "30%")
        send = Mock(return_value=dict(version=1, status=dict(revision=3)))
        for option, expected in (("40s", "40s"), ("default", None)):
            args = self.args("set-estimate", "8", "30", "--uncertainty", option)
            dispatch(args, send, self.out, self.err, {})
            self.assertEqual(send.call_args.args[1]["uncertainty"], expected)
        dispatch(self.args("uncertainty", "15", "10"), send, self.out, self.err, {})
        send.assert_called_with("/v1/uncertainty", dict(uncertainty_defaults=dict(percent=15, minimum_seconds=10),
                                                      revision=3))
        dispatch(self.args("blocks", "--exclusive", "10", "--shared", "30"), send, self.out, self.err, {})
        send.assert_called_with("/v1/blocks", dict(blocks=dict(exclusive_minutes=10, shared_minutes=30), revision=3))

    def test_submit_detach_and_control(self):
        send = Mock(return_value=dict(ticket=7, version=5, status=dict(revision=6), mode="priority", attempt=1,
                                      review=dict(revision=3)))
        with patch("omq.cli.follow", return_value=3) as follow_mock:
            self.assertEqual(dispatch(self.args("run","--detach","--","ls"), send, self.out, self.err, {}), 0)
            self.assertEqual(self.out.getvalue(), "7\n")
            self.assertEqual(dispatch(self.args("run","--","ls"), send, self.out, self.err, {}), 3)
            self.assertIn("7", self.err.getvalue())
            for op in [("wait","1"), ("logs","2"), ("logs","3","--follow")]:
                self.assertEqual(dispatch(self.args(*op), send, self.out, self.err, {}), 3)
            self.assertEqual(follow_mock.call_count, 4)
        for args, path in [(("authorize","agent1","--project","local","--local-exec"), "/v1/agents"),
                           (("revoke","agent1"), "/v1/revoke"),
                           (("health",), "/v1/health"), (("events","--after","20"), "/v1/events?after=20"),
                           (("status",), "/v1/snapshot"), (("job","1"), "/v1/jobs/1"),
                           (("estimate","--profile","build","--scale","--size","3"), "/v1/estimates"),
                           (("backup","weekly"), "/v1/backup"), (("mode",), "/v1/snapshot"),
                           (("mode","throughput"), "/v1/mode"), (("mode","strict"), "/v1/mode"),
                           (("pause",), "/v1/paused"),
                           (("drain",), "/v1/draining"), (("resume",), "/v1/paused"), (("accept",), "/v1/draining"),
                           (("headroom","--cpu","25","--ram","2"), "/v1/headroom"),
                           (("blocks","--exclusive","10","--shared","30"), "/v1/blocks"),
                           (("reminder","4"), "/v1/reminder"),
                           (("cancel","1","--reason","superseded"), "/v1/jobs/1/cancel"),
                           (("priority","1","2"), "/v1/jobs/1/priority"), (("cancel","1"), "/v1/jobs/1/cancel"),
                           (("set-estimate","1","clear"), "/v1/jobs/1/estimate"),
                           (("set-estimate","1","100","--source","observed"), "/v1/jobs/1/estimate"),
                           (("answered","1","--question-revision","2"), "/v1/jobs/1/review"),
                           (("progress","1","1","2","--stage","Compiling"), "/v1/jobs/1/progress"),
                           (("progress","1","1","2","--revision","5","--generation","1"), "/v1/jobs/1/progress")]:
            with self.subTest(args=args):
                self.assertEqual(dispatch(self.args(*args), send, self.out, self.err, {}), 0)
                self.assertEqual(send.call_args.args[0], path)
        self.assertEqual(send.call_args.args[1], dict(revision=5, generation=1, done=1, total=2))

    def test_attached_commands(self):
        send = Mock(return_value=dict(ticket=7))
        with patch("omq.cli.attach",return_value=9) as console:
            for args in [("run","--interactive","--","ls"), ("attach","7")]:
                self.assertEqual(dispatch(self.args(*args),send,self.out,self.err,{}),9)
            self.assertEqual(console.call_count,2)
            self.assertTrue(send.call_args.args[1]["interactive"])

    def test_stdio_is_only_a_transport_to_one_authenticated_service(self):
        send = Mock(side_effect=[{},dict(id=1,result={})])
        self.assertEqual(bridge(send,StringIO('\n{}\n{"id":1}\n'),self.out),0)
        self.assertEqual(json.loads(self.out.getvalue()),{"id":1,"result":{}})
        send.assert_called_with("/mcp",dict(id=1))
        with patch("omq.cli.sys.stdin",StringIO('{"id":2}\n')), patch("omq.cli.sys.stdout",StringIO()), \
             patch("omq.cli.call",return_value={"id":2}) as call:
            self.assertEqual(main(["--home",str(self.home),"mcp"]),0)
            self.assertEqual(call.call_args.args[1],"agent")

    def test_main_and_private_entrypoints(self):
        path = str(self.home / "other")
        with patch("omq.cli.sys.stdout", self.out), patch("omq.cli.sys.stderr", self.err), \
                patch("omq.cli.serve") as serve, patch("omq.cli.call") as send:
            self.assertEqual(main(["--home",path,"init"]), 0)
            self.assertTrue((Path(path)/"policy.json").exists())
            self.assertNotIn("token", self.out.getvalue())
            self.assertEqual(main(["--home",path,"serve"]), 0)
            serve.assert_called_once()
            send.return_value = {"history":[]}
            self.assertEqual(main(["--home",path,"history"]), 0)
            send.side_effect = KeyboardInterrupt
            self.assertEqual(main(["history"]), 130)
            send.side_effect = OSError("down")
            self.assertEqual(main(["status"]), EXIT_FAILURE)
            self.assertIn("omq: down", self.err.getvalue())
            send.side_effect = ConnectionRefusedError(10061, "No connection could be made")
            self.assertEqual(main(["status"]), EXIT_FAILURE)
            self.assertIn("queue service is not running", self.err.getvalue())
            self.assertNotIn("10061", self.err.getvalue())
            self.assertEqual(main(["--home",path,"init"]), EXIT_FAILURE)
        with patch("omq.cli.sys.stdin") as stdin, patch("omq.cli.supervise") as supervise, \
                patch("omq.cli.command",return_value=25):
            stdin.buffer = BytesIO(b"{}")
            self.assertEqual(main(["_runner"]), 0)
            supervise.assert_called_once_with({})
            self.assertEqual(main(["_exec"]), 25)
        display({"named":2}, self.out)
        self.assertIn("named", self.out.getvalue())

    def test_corrupt_database_aborts_startup_without_exposing_a_traceback(self):
        import sqlite3
        with patch("omq.cli.serve", side_effect=sqlite3.DatabaseError("corrupt database")), \
             patch("omq.cli.sys.stderr", self.err):
            self.assertEqual(main(["serve"]), EXIT_FAILURE)
        self.assertIn("corrupt database", self.err.getvalue())
        self.assertNotIn("Traceback", self.err.getvalue())

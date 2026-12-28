"""Use isolated machines and controlled commands. No installed daemon is contacted."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from queue import Queue
import unittest
import psutil
from omq.client import call, request
from omq import CONFLICT, EXIT_FAILURE, POLL_SECONDS, TIMEOUT, Fault, digest
from omq.cli import follow
from omq.client import _challenge, supervisor
from omq.config import read, connect_info, private_write
from omq import proofs
from omq.runner import receipt_file
from omq.waits import HOLD_LIMIT, HOLD_SECONDS

PYTHON = [sys.executable, "-B"]
LIMIT = 25
ALONE = ("--exclusive-reason", "Holds the whole machine.")
BLOCKED = """import socket, sys
with socket.create_connection(('127.0.0.1', int(sys.argv[1])), timeout=20) as s:
    print('started', flush=True)
    assert s.recv(1) == b'!'
print('completed', flush=True)
sys.exit(17)"""


class Machine(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name) / "host"
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("OMQ_", "ORCA_"))}
        self.cli = PYTHON + ["-m", "omq", "--home", str(self.home)]
        self.run_cli("init", "--cores", "2", "--ram", "4", "--gpu-slots", "1")
        self.boot()

    def boot(self):
        self.server = subprocess.Popen(self.cli + ["serve"], env=self.env, stdout=subprocess.PIPE,
                                       text=True, start_new_session=True)
        self.addCleanup(self.close, self.server)
        ready = Queue()
        threading.Thread(target=lambda: ready.put(self.server.stdout.readline()), daemon=True).start()
        self.assertIn("ready", ready.get(timeout=LIMIT))

    @staticmethod
    def close(server):
        if server.poll() is None:
            server.terminate()
        server.wait(timeout=LIMIT)
        server.stdout.close()

    def run_cli(self, *args, code=0):
        response = subprocess.run(self.cli + list(args), capture_output=True, env=self.env, timeout=LIMIT)
        self.assertEqual(response.returncode, code, response.stderr.decode())
        return response.stdout

    def barrier(self):
        listener = socket.socket()
        self.addCleanup(listener.close)
        listener.settimeout(LIMIT)
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        return listener, PYTHON + ["-c", BLOCKED, str(listener.getsockname()[1])]

    def test_submitting_shell_exits_before_job_finishes_and_before_next_admission(self):
        listener, command = self.barrier()
        submit = self.cli + ["run", "--detach", *ALONE, "--name", "Gate", "--key", "alpha", "--"] + command
        shell = (["/bin/sh", "-c", '"$@"', "submitter"] if os.name == "posix" else
                 [os.environ["COMSPEC"], "/d", "/c"])
        ticket = subprocess.check_output(shell + submit, timeout=LIMIT, env=self.env, text=True).strip()
        self.assertEqual(ticket, "1")
        with listener.accept()[0] as connection:
            self.assertEqual(subprocess.check_output(submit, timeout=LIMIT, env=self.env, text=True).strip(), ticket)
            other = self.run_cli("run", "--detach", "--name", "Second", "--", *PYTHON, "-c", "print(42)").strip().decode()
            status = json.loads(self.run_cli("status"))
            self.assertEqual([j["ticket"] for j in status["jobs"]["running"]], [1])
            self.assertEqual([j["ticket"] for j in status["jobs"]["waiting"]], [2])
            self.assertNotIn("socket.create_connection", json.dumps(status))
            connection.sendall(b"!")
        result = json.loads(self.run_cli("wait", ticket, code=17))
        self.assertEqual((result["outcome"], result["exit_code"]), ("failed", 17))
        self.assertEqual(self.run_cli("logs", ticket).splitlines(), [b"started", b"completed"])
        self.assertEqual(json.loads(self.run_cli("wait", other))["outcome"], "succeeded")
        self.assertEqual(self.run_cli("logs", other).strip(), b"42")

    def test_waiting_clients_hold_one_read_each_until_the_job_moves(self):
        listener, command = self.barrier()
        self.run_cli("run", "--detach", "--", *command)
        sent = []

        def send(path, body=None, hold=0):
            sent.append(path)
            return call(self.home, "owner", path, body, hold=hold)

        outputs = {op: StringIO() for op in ("follow", "wait")}
        for out in outputs.values():
            out.buffer = BytesIO()
        results = {}
        threads = [threading.Thread(target=lambda op=op: results.update({op: follow(send, 1, outputs[op], op)}))
                   for op in outputs]
        for thread in threads:
            thread.start()
        with listener.accept()[0] as connection:
            deadline = time.monotonic() + LIMIT
            while b"started" not in outputs["follow"].buffer.getvalue() and time.monotonic() < deadline:
                time.sleep(POLL_SECONDS)
            before = len(sent)
            time.sleep(1)
            idle = len(sent) - before
            connection.sendall(b"!")
            finished = time.monotonic()
            for thread in threads:
                thread.join(LIMIT)
        # Polling sent ten reads a second per client. A held read sends none until the job moves.
        self.assertLessEqual(idle, 2)
        self.assertLess(time.monotonic() - finished, TIMEOUT)
        self.assertEqual(results, {"follow": 0, "wait": 17})
        self.assertEqual(outputs["follow"].buffer.getvalue().splitlines(), [b"started", b"completed"])
        self.assertTrue(all("wait=" in path for path in sent))

    def held(self, info, path):
        """Open a read the daemon holds and leave it unanswered, as a waiting client does."""
        nonce = proofs.nonce()
        challenge = _challenge(info["port"])
        connection = HTTPConnection("127.0.0.1", info["port"], timeout=LIMIT)
        self.addCleanup(connection.close)
        connection.request("GET", path, headers={
            "Authorization": proofs.authorization(info["verifier"], info["id"], challenge, nonce, "GET", path),
            "X-OMQ-Machine": info["machine"], "X-OMQ-Instance": info["instance"]})
        return connection

    def test_work_moves_at_once_beside_lost_readers_and_more_waiting_clients_than_the_hold_limit(self):
        listener, command = self.barrier()
        self.run_cli("run", "--detach", *ALONE, "--", *command)
        with listener.accept()[0] as connection:
            info = connect_info(self.home, "owner")
            queued = [int(self.run_cli("run", "--detach", *ALONE, "--", *PYTHON, "-c", "pass")) for _ in range(2)]
            version = call(self.home, "owner", f"/v1/jobs/{queued[1]}")["version"]
            path = f"/v1/jobs/{queued[1]}?version={version}&wait={HOLD_SECONDS}"
            with ThreadPoolExecutor(max_workers=16) as clients:
                waiting = list(clients.map(lambda _: self.held(info, path), range(HOLD_LIMIT + 60)))
            for lost in waiting[::4]:
                lost.close()
            spent = {}

            def timed(name, action):
                started = time.monotonic()
                result = action()
                spent[name] = time.monotonic() - started
                return result
            added = timed("submit", lambda: call(self.home, "owner", "/v1/jobs", dict(
                key="late", name="Late", argv=[*PYTHON, "-c", "pass"], cwd=os.getcwd())))["ticket"]
            timed("read", lambda: call(self.home, "owner", "/v1/snapshot"))
            row = call(self.home, "owner", f"/v1/jobs/{queued[0]}")
            timed("priority", lambda: call(self.home, "owner", f"/v1/jobs/{queued[0]}/priority",
                                           dict(revision=row["version"], previous=0, priority=5)))
            row = call(self.home, "owner", f"/v1/jobs/{added}")
            timed("cancel", lambda: call(self.home, "owner", f"/v1/jobs/{added}/cancel", dict(revision=row["version"])))
            connection.sendall(b"!")
            finished = time.time()
        first, second = (json.loads(self.run_cli("wait", str(n), code=code)) for n, code in ((1, 17), (queued[0], 0)))
        spent["finish"] = first["ended_at"] - finished
        spent["next start"] = second["attempt_since"] - first["ended_at"]
        self.assertLess(max(spent.values()), TIMEOUT, spent)
        self.assertEqual(json.loads(self.run_cli("wait", str(queued[1])))["outcome"], "succeeded")

    def test_restart_after_hard_stop_recovers_running_command_and_guards_against_replay(self):
        listener, command = self.barrier()
        submission = ["run", "--detach", "--key", "offline", "--", *command]
        self.run_cli(*submission)
        with listener.accept()[0] as connection:
            before = read(self.home / "runtime.json")
            stale = connect_info(self.home, "owner")
            self.server.kill()
            self.close(self.server)
            self.boot()
            after = read(self.home / "runtime.json")
            self.assertNotEqual(before["instance"], after["instance"])
            self.assertEqual(before["port"], after["port"])
            with self.assertRaises(Fault) as caught:
                request(stale, "/v1/mode", {"mode": "shortest", "revision": 1})
            self.assertEqual(caught.exception.status, CONFLICT)
            self.assertEqual(self.run_cli(*submission).strip(), b"1")
            self.assertEqual(call(self.home, "owner", "/v1/jobs/1")["attempt"], 1)
            connection.sendall(b"!")
        self.run_cli("wait", "1", code=17)
        self.assertEqual(self.run_cli("logs", "1").splitlines(), [b"started", b"completed"])
        self.assertEqual(self.run_cli(*submission).strip(), b"1")
        self.assertEqual(len(json.loads(self.run_cli("history"))["history"]), 1)

    def offline(self):
        listener, command = self.barrier()
        self.run_cli("run", "--detach", *ALONE, "--", *command)
        handle = listener.accept()[0]
        self.addCleanup(handle.close)
        self.server.kill()
        self.close(self.server)
        return handle

    def durable_result(self):
        result = receipt_file(self.home, 1, 1)
        deadline = time.monotonic() + LIMIT
        while not result.exists():
            self.assertLess(time.monotonic(), deadline, "No offline supervisor outcome")
            threading.Event().wait(0.03)
        return read(result)

    def test_completion_while_server_down_is_not_replayed_or_timed_at_recovery(self):
        self.offline().sendall(b"!")
        signed = self.durable_result()
        self.assertEqual(signed["exit_code"], 17)
        self.boot()
        result = json.loads(self.run_cli("wait", "1", code=17))
        self.assertEqual(result["ended_at"], signed["ended_at"])
        self.assertEqual(result["attempt"], 1)
        self.assertEqual(self.run_cli("logs", "1").splitlines(), [b"started", b"completed"])

    def test_daemon_never_comes_back_supervisor_fences_its_process(self):
        connection = self.offline()
        self.assertEqual(connection.recv(1), b"")
        proof = self.durable_result()
        self.assertEqual(proof["reason"], "lease_lost")
        self.assertNotEqual(proof["exit_code"], 0)
        self.boot()
        row = json.loads(self.run_cli("wait", "1", code=EXIT_FAILURE))
        self.assertEqual(row["outcome"], "unconfirmed")
        self.assertEqual(row["stop_reason"], "expired")
        self.assertEqual(self.run_cli("logs", "1").strip(), b"started")

    def test_killing_foreground_observer_leaves_command_and_log_alive(self):
        listener,command = self.barrier()
        client = subprocess.Popen(self.cli + ["run","--",*command],stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL,env=self.env)
        try:
            with listener.accept()[0] as connection:
                client.kill()
                client.wait(timeout=LIMIT)
                self.assertEqual(call(self.home,"owner","/v1/jobs/1")["state"],"running")
                connection.sendall(b"!")
        finally:
            if client.poll() is None:
                client.kill()
                client.wait(timeout=LIMIT)
        self.run_cli("wait","1",code=17)
        self.assertIn(b"completed",self.run_cli("logs","1"))

    def test_runner_dies_and_only_verified_command_group_is_fenced_before_reuse(self):
        listener,command = self.barrier()
        if os.name == "posix":
            # Move the child to its own process group within our supervisor's session.
            command = [*PYTHON,"-c",
                       "import os,subprocess,sys; p=subprocess.Popen(sys.argv[1:]); sys.exit(p.wait())",
                       *PYTHON,"-c","import os; os.setpgid(0,0)\n"+BLOCKED,command[-1]]
        self.run_cli("run","--detach",*ALONE,"--",*command)
        with listener.accept()[0] as connection:
            row = call(self.home,"owner","/v1/jobs/1")
            child = psutil.Process(row["pid"])
            self.assertEqual(child.create_time(), row["born"])
            runner = child.parent()
            self.assertEqual(runner.cmdline()[-3:], ["-m","omq","_runner"])
            self.assertEqual(runner.ppid(), self.server.pid)
            runner.kill()
            self.run_cli("run","--detach","--",*PYTHON,"-c","print('released')")
            self.assertEqual(call(self.home,"owner","/v1/jobs/2")["state"],"waiting")
            self.assertEqual(connection.recv(1),b"")
        result = json.loads(self.run_cli("wait","1",code=EXIT_FAILURE))
        self.assertEqual(result["outcome"],"unconfirmed")
        self.run_cli("wait","2")
        self.assertEqual(self.run_cli("logs","2").strip(),b"released")

    def test_another_daemon_cannot_take_over_or_wipe_the_database(self):
        self.run_cli("serve", code=EXIT_FAILURE)
        self.run_cli("init", code=EXIT_FAILURE)
        self.assertTrue(self.server.poll() is None)
        self.assertEqual(json.loads(self.run_cli("health"))["instance"], read(self.home / "runtime.json")["instance"])

    def test_agent_credentials_survive_restart_and_cannot_cross_workers(self):
        for agent in ("alice", "bob"):
            self.run_cli("authorize", agent, "--project", "local", "--dispatch", "ctx_" + agent,
                         "--local-exec", "--worktree", os.getcwd())
        self.close(self.server)
        self.boot()
        self.run_cli("--client", "alice", "run", "--detach", "--name", "Check location", "--estimate", "15",
                     "--description", "Confirm the working directory.", "--", *PYTHON, "-c",
                     "import os; print(os.environ['OMQ_CLIENT'], os.getcwd())")
        alice = json.loads(self.run_cli("--client", "alice", "wait", "1"))
        self.assertEqual((alice["actor"], alice["dispatchId"]), ("alice", "ctx_alice"))
        self.assertEqual(self.run_cli("--client", "alice", "logs", "1").decode().strip(), "alice " + os.getcwd())
        self.run_cli("--client", "bob", "logs", "1", code=EXIT_FAILURE)
        self.run_cli("--client", "alice", "mode", "throughput", code=EXIT_FAILURE)
        self.run_cli("revoke", "alice")
        self.run_cli("--client", "alice", "job", "1", code=EXIT_FAILURE)

    def test_orchestrator_mcp_and_cli_share_one_authority(self):
        status = json.loads(self.run_cli("status"))["status"]
        args = {k:status[k] for k in ("instance","machine","revision")}
        args.update(mode="throughput",previous="priority")
        messages = [dict(method="initialize",id=1,params={"protocolVersion":"2025-11-25"}),
                    dict(method="notifications/initialized"),
                    dict(method="tools/call",id=2,params=dict(name="queue_set_mode",arguments=args)),
                    dict(method="tools/call",id=3,params=dict(name="queue_snapshot"))]
        data = "\n".join(json.dumps(dict(m,jsonrpc="2.0")) for m in messages) + "\n"
        result = subprocess.run(self.cli + ["--client","orchestrator","mcp"],input=data,env=self.env,
                                capture_output=True,text=True,timeout=LIMIT)
        self.assertEqual(result.returncode,0,result.stderr)
        replies = [json.loads(row) for row in result.stdout.splitlines()]
        self.assertEqual([r["id"] for r in replies], [1,2,3])
        self.assertFalse(replies[1]["result"]["isError"])
        self.assertEqual(replies[2]["result"]["structuredContent"]["status"]["mode"],"throughput")
        self.assertEqual(json.loads(self.run_cli("mode"))["mode"],"throughput")
        self.run_cli("mode", "strict")
        self.assertEqual(json.loads(self.run_cli("mode"))["mode"], "strict")
        self.assertEqual(json.loads(self.run_cli("events"))["events"][0]["actor"],"orchestrator")

    def test_interactive_terminal_survives_detach_and_reconnect(self):
        interactive = "import os; print('tty',os.isatty(0),flush=True); print('reply',input('question> '),flush=True)"
        self.run_cli("run","--interactive","--detach","--",*PYTHON,"-c",interactive)
        first = subprocess.run(self.cli + ["attach","1"], input=b"\x1d", env=self.env,
                               capture_output=True, timeout=LIMIT)
        self.assertEqual(first.returncode, 0, first.stderr.decode())
        self.assertEqual(call(self.home, "owner", "/v1/jobs/1")["state"], "running")
        self.close(self.server)
        self.boot()
        second = subprocess.run(self.cli + ["attach","1"], input=b"hello\n", env=self.env,
                                capture_output=True, timeout=LIMIT)
        self.assertEqual(second.returncode, 0, second.stderr.decode())
        self.assertIn(b"reply hello", second.stdout)
        if os.name == "posix":
            self.assertIn(b"tty True", second.stdout)
        row = json.loads(self.run_cli("wait", "1"))
        self.assertEqual((row["outcome"], row["attempt"]), ("succeeded", 1))
        self.assertNotIn("hello",self.run_cli("events").decode())

    def impostor(self, port):
        heard = []

        class Listener(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                return None

            def answer(self):
                length = int(self.headers.get("Content-Length") or 0)
                heard.append(self.requestline + "\n" + str(self.headers) + self.rfile.read(length).decode())
                body = json.dumps({"challenge": "i" * 22} if self.path == "/v1/challenge" else
                                  {"jobs": {"running": [], "waiting": []}, "status": {}, "action": "run"}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("X-OMQ-Proof", "0" * 64)
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = answer

        server = ThreadingHTTPServer(("127.0.0.1", port), Listener)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        return heard

    def test_a_listener_that_takes_the_port_while_the_daemon_is_down_learns_nothing_and_is_not_believed(self):
        self.run_cli("run", "--detach", "--", *PYTHON, "-c", "print(1)")
        self.run_cli("wait", "1")
        port = read(self.home / "runtime.json")["port"]
        self.close(self.server)
        heard = self.impostor(port)
        failed = subprocess.run(self.cli + ["status"], capture_output=True, env=self.env, timeout=LIMIT)
        self.assertEqual(failed.returncode, EXIT_FAILURE)
        self.assertIn(b"did not prove", failed.stderr)
        with self.assertRaisesRegex(Fault, "did not prove"):
            supervisor(self.home, dict(machine=read(self.home / "runtime.json")["machine"], ticket=1,
                                       generation=1, token="lease-secret"), "heartbeat", serial=1)
        nested = dict(self.env, OMQ_PARENT_TICKET="1", OMQ_PARENT_GENERATION="1", OMQ_PARENT_HANDLE="scope-secret")
        child = subprocess.run(self.cli + ["run", "--", *PYTHON, "-c", "print(1)"], capture_output=True, env=nested,
                               timeout=LIMIT)
        self.assertEqual(child.returncode, EXIT_FAILURE)
        self.assertIn(b"did not prove", child.stderr)
        panel = subprocess.run(["node", "tests/panel.fixture.mjs", str(self.home), "read"], capture_output=True,
                               timeout=LIMIT, env=self.env)
        # The worker shows its usual offline state. It refused the listener's snapshot.
        self.assertNotEqual(panel.returncode, 0)
        self.assertIn(b"Disconnected", panel.stderr)
        tokens = [read(self.home / f"{name}.json")["token"] for name in ("owner", "panel", "orchestrator", "agent")]
        tokens += ["lease-secret", "scope-secret"]
        transcript = "\n".join(heard)
        self.assertGreaterEqual(transcript.count("/v1/challenge"), 4)
        self.assertIn("X-OMQ-Parent", transcript)
        for secret in tokens:
            self.assertNotIn(secret, transcript)
            self.assertNotIn(digest(secret), transcript)
        self.assertNotIn("Bearer", transcript)

    def panel(self, action="read"):
        output = subprocess.run(["node","tests/panel.fixture.mjs",str(self.home),action], capture_output=True,
                                timeout=LIMIT, env=self.env)
        self.assertEqual(output.returncode,0,output.stderr.decode())
        self.assertNotIn(read(self.home / "panel.json")["token"], output.stdout.decode())
        return json.loads(output.stdout)

    def test_worker_restart_and_permanent_absence_never_own_work(self):
        listener, command = self.barrier()
        self.run_cli("run","--detach",*ALONE,"--",*command)
        with listener.accept()[0] as connection:
            self.run_cli("run", "--detach", "--estimate", "15", "--uncertainty", "100%", "--",
                         *PYTHON, "-c", "print('done')")
            initial = self.panel("edit")
            returned = self.panel()
            self.assertEqual(returned["jobs"]["running"][0]["pid"],initial["jobs"]["running"][0]["pid"])
            pending = returned["jobs"]["waiting"][0]
            self.assertEqual((pending["priority"],pending["estimate_seconds"]),(1,120))
            self.assertEqual((pending["initial_uncertainty_seconds"], pending["uncertainty_seconds"]), (15, 40))
            connection.sendall(b"!")
        self.run_cli("wait","1",code=17)
        self.run_cli("wait","2")
        self.assertEqual(len(json.loads(self.run_cli("history"))["history"]),2)
        self.assertEqual([row["outcome"] for row in self.panel()["history"]],["succeeded","failed"])
        self.assertTrue(self.panel()["history"][0]["within_initial_estimate"])
        self.run_cli("run","--detach","--",*PYTHON,"-c","print('no panel ever')")
        self.run_cli("wait","3")
        self.assertEqual(self.run_cli("logs","3").strip(),b"no panel ever")

    def test_nested_exclusive_parent_lends_grant_to_synchronous_child(self):
        output = self.run_cli("run", *ALONE, "--cores", "2", "--", *PYTHON, "-m", "omq",
                              "run", "--cores", "2", "--", *PYTHON, "-c", "print('child output')")
        self.assertIn(b"child output", output)
        child = call(self.home, "owner", "/v1/jobs/2")
        self.assertEqual((child["parent"], child["exit_code"]), (1, 0))
        self.assertEqual(call(self.home, "owner", "/v1/jobs/1")["outcome"], "succeeded")

    def test_light_work_runs_at_the_lowest_priority_beside_an_exclusive_job(self):
        listener, command = self.barrier()
        self.run_cli("run", "--detach", *ALONE, "--", *command)
        with listener.accept()[0] as connection:
            idle = "getattr(psutil, 'IDLE_PRIORITY_CLASS', 19)"
            output = self.run_cli("run", "--light", "--estimate", "30", "--", *PYTHON, "-c",
                                  f"import psutil, time; time.sleep(1); print(psutil.Process().nice() == {idle})")
            self.assertEqual(output.strip(), b"True")
            connection.sendall(b"!")
            self.run_cli("wait", "1", code=17)
        light, alone = (json.loads(self.run_cli("job", n)) for n in ("2", "1"))
        self.assertEqual((light["light"], light["outcome"], alone["exclusive_reason"]), (True, "succeeded", ALONE[1]))
        self.assertEqual(alone["light_overlap"], [2])
        self.assertEqual(light["overlapped"], [1])

    def test_cancel_only_target_and_report_in_history(self):
        listener, command = self.barrier()
        self.run_cli("run", "--detach", *ALONE, "--", *command)
        with listener.accept()[0]:
            self.run_cli("cancel", "1")
            result = json.loads(self.run_cli("wait", "1", code=125))
        self.assertEqual(result["outcome"], "cancelled")
        self.assertEqual(self.run_cli("run", "--", *PYTHON, "-c", "print(2)").strip(), b"2")

    def test_panel_can_end_a_manual_window_then_read_its_result_after_restart(self):
        self.close(self.server)
        path = self.home / "policy.json"
        policy = read(path)
        policy["projects"]["local"]["types"]["inspect"] = dict(
            access="window", human_prompt={"en": "Inspect the preview"})
        private_write(path, policy)
        self.boot()
        listener, command = self.barrier()
        self.run_cli("run", "--detach", "--type", "inspect", "--manual", "--", *command)
        with listener.accept()[0]:
            self.run_cli("run", "--detach", "--", *PYTHON, "-c", "print('resumed')")
            self.assertEqual(self.panel()["jobs"]["waiting"][0]["ticket"], 2)
            self.panel("end-manual")
            result = json.loads(self.run_cli("wait", "1", code=EXIT_FAILURE))
        self.assertEqual((result["outcome"], result["cancelled_by"]), ("cancelled", "panel"))
        self.run_cli("wait", "2")
        self.assertEqual(self.run_cli("logs", "2").strip(), b"resumed")
        self.close(self.server)
        self.boot()
        outcomes = {row["ticket"]: row["outcome"] for row in self.panel()["history"]}
        self.assertEqual(outcomes, {1: "cancelled", 2: "succeeded"})

    def test_two_hosts_are_independent_and_stale_instances_fail_closed(self):
        first = self.home
        self.run_cli("mode", "shortest")
        self.run_cli("headroom", "--cpu", "50", "--ram", "1")
        self.run_cli("blocks", "--exclusive", "5", "--shared", "10")
        self.run_cli("pause")
        self.run_cli("run", "--detach", "--key", "same", "--", *PYTHON, "-c", "print('first')")
        self.home = first.parent / "other"
        self.cli[-1] = str(self.home)
        self.run_cli("init", "--cores", "1", "--ram", "2")
        self.boot()
        self.assertEqual(self.run_cli("run", "--key", "same", "--", *PYTHON, "-c", "print('second')").strip(), b"second")
        self.assertEqual(call(first, "owner", "/v1/jobs/1")["state"], "waiting")
        self.assertEqual(call(self.home, "owner", "/v1/snapshot")["status"]["mode"], "priority")
        self.assertEqual(call(self.home, "owner", "/v1/snapshot")["status"]["blocks"], dict(exclusive_minutes=15, shared_minutes=20))
        self.assertEqual(call(first, "owner", "/v1/snapshot")["status"]["blocks"], dict(exclusive_minutes=5, shared_minutes=10))
        self.assertNotEqual(read(first / "runtime.json")["port"], read(self.home / "runtime.json")["port"])
        self.assertEqual(len(call(first, "owner", "/v1/history")["history"]), 0)
        self.cli[-1] = str(first)
        self.run_cli("resume")
        self.run_cli("wait", "1")
        self.assertEqual(self.run_cli("logs", "1").strip(), b"first")


    def test_panel_settings_and_agent_review_survive_an_offline_editor(self):
        self.close(self.server)
        config = read(self.home / "policy.json")
        project = config["projects"]["local"]
        project.update(require_dispatch=True, require_estimate=True, require_priority=True)
        project["recipes"] = {"check": dict(type="job", cwd=str(self.home.parent),
                                             argv=PYTHON + ["-c", "print('recipe complete')"])}
        private_write(self.home / "policy.json", config)
        self.boot()
        self.run_cli("authorize", "eve", "--project", "local", "--dispatch", "ctx_eve")
        status = json.loads(self.run_cli("--client", "eve", "status"))["status"]
        args = dict(machine=status["machine"], instance=status["instance"], name="Check", key="one",
                    description="Verify the release with operator approval.",
                    priority=1, estimate=15, recipe="check", review=dict(question="Ready?", impact="Needs CPU"))
        msg = dict(jsonrpc="2.0", id=1, method="tools/call", params={"name": "queue_submit", "arguments": args})
        submission = subprocess.run(self.cli + ["--client", "eve", "mcp"], input=json.dumps(msg) + "\n",
                                    capture_output=True, timeout=LIMIT, env=self.env, text=True)
        self.assertEqual(submission.returncode, 0, submission.stderr)
        ticket = json.loads(submission.stdout)["result"]["structuredContent"]["ticket"]
        snapshot = self.panel("settings")
        self.assertEqual(snapshot["reviews"][0]["question"], "Ready?")
        self.assertEqual(snapshot["reviews"][0]["dispatchId"], "ctx_eve")
        self.assertEqual(snapshot["jobs"]["running"], [])
        self.close(self.server)
        self.boot()
        saved = json.loads(self.run_cli("mode"))
        self.assertEqual((saved["mode"], saved["queue_cores"], saved["ram_floor_gb"]), ("shortest", 1, 1))
        self.run_cli("--client", "eve", "answered", str(ticket), "--question-revision", "1")
        self.run_cli("--client", "eve", "wait", str(ticket))
        self.assertEqual(self.run_cli("--client", "eve", "logs", str(ticket)).strip(), b"recipe complete")
        final = self.panel()
        self.assertEqual(final["reviews"], [])
        self.assertEqual(final["history"][0]["actor"], "eve")
        self.assertEqual(final["history"][0]["description"], args["description"])
        self.assertEqual(final["history"][0]["review"]["resolved_by"], "eve")
        self.assertEqual(final["status"]["activity"]["hourly"][-1], 1)
        self.assertEqual(final["status"]["activity"]["samples"], 1)

    def test_only_the_submitting_agent_can_recover_the_live_terminal_after_restart(self):
        for who in ("alice", "bob"):
            self.run_cli("--client", "owner", "authorize", who, "--project", "local", "--local-exec",
                         "--dispatch", "ctx_" + who)
        listener, _ = self.barrier()
        prompt = """import os, socket, sys
with socket.create_connection(('127.0.0.1', int(sys.argv[1])), timeout=20) as signal:
    print('ready', flush=True)
    print(os.environ['OMQ_CLIENT'], input('answer> '), flush=True)"""
        self.run_cli("--client", "alice", "run", "--interactive", "--detach",
                     "--name", "Check console", "--description", "Verify interactive input.", "--estimate", "60",
                     "--", *PYTHON, "-c", prompt, str(listener.getsockname()[1]))
        with listener.accept()[0]:
            endpoint = "/v1/jobs/1/attach"
            with self.assertRaises(Fault) as exception:
                call(self.home, "bob", endpoint, dict(generation=1))
            self.assertEqual(exception.exception.status, 403)
            key = call(self.home, "alice", endpoint, dict(generation=1))["key"]
            with self.assertRaises(Fault) as exception:
                call(self.home, "alice", endpoint, dict(generation=1))
            self.assertEqual(exception.exception.status, CONFLICT)
            self.close(self.server)
            self.boot()
            with self.assertRaises(Fault) as exception:
                call(self.home, "alice", "/v1/jobs/1/input", dict(key=key, generation=1, serial=1, data="eA=="))
            self.assertEqual(exception.exception.status, CONFLICT)
            result = subprocess.run(self.cli + ["--client", "alice", "attach", "1"], input=b"confirmed\n",
                                    capture_output=True, timeout=LIMIT, env=self.env)
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        self.assertIn(b"alice confirmed", result.stdout)
        self.assertNotIn(b"confirmed", self.run_cli("events"))
        self.assertEqual(json.loads(self.run_cli("job", "1"))["attempt"], 1)


if __name__ == "__main__":
    unittest.main()

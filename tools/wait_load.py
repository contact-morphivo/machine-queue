"""Measure what waiting clients cost an idle daemon: held reads against the earlier polling loop.

Run from the repository root with the checkout's environment:

    .venv/bin/python tools/wait_load.py [--clients 60] [--seconds 30]

A disposable daemon with one core gets one silent running job and a waiting job per wait client.
Half the clients follow the running job's log and half wait for a queued job. Each phase runs
the same clients for the same time: first the earlier loop, one read every poll interval, then
the current `omq` followers. The report gives authenticated reads, HTTP exchanges (a challenge
and a request per read) and CPU seconds of the daemon and of the clients. Nothing outside the
temporary home is touched and the daemon listens on an unused loopback port.
"""
import argparse
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import psutil  # noqa: E402

from omq import POLL_SECONDS  # noqa: E402
from omq.cli import follow, parser, submit_body  # noqa: E402
from omq.client import call, copy_page  # noqa: E402

READY_SECONDS = 30
SLEEP = "import time; time.sleep(3600)"


class Clients:
    """Counted reads for one phase."""

    def __init__(self, home):
        self.home = home
        self.reads = 0
        self.failed = 0
        self.lock = threading.Lock()
        self.stop = threading.Event()

    def send(self, path, body=None, hold=0):
        with self.lock:
            self.reads += 1
        return call(self.home, "owner", path, body, hold=hold)

    def poll_logs(self, ticket):
        # The earlier polling loop: a log page every poll interval while there is no output.
        offset = 0
        while not self.stop.is_set():
            page = copy_page(self.send, f"/v1/jobs/{ticket}", offset, BytesIO())
            offset = page["offset"]
            if not page["data"]:
                time.sleep(POLL_SECONDS)

    def poll_job(self, ticket):
        while not self.stop.is_set() and "outcome" not in self.send(f"/v1/jobs/{ticket}"):
            time.sleep(POLL_SECONDS)

    def follow(self, ticket, op):
        out = StringIO()
        out.buffer = BytesIO()
        follow(self.send, ticket, out, op)


def submit(home, *argv):
    opts = parser({}).parse_args(["run", "--detach", "--", *argv])
    return call(home, "owner", "/v1/jobs", submit_body(opts, {}))["ticket"]


def start(home, env):
    cli = [sys.executable, "-B", "-m", "omq", "--home", str(home)]
    subprocess.run(cli + ["init", "--cores", "1", "--ram", "1"], env=env, check=True, capture_output=True)
    server = subprocess.Popen(cli + ["serve"], env=env, stdout=subprocess.PIPE, text=True)
    ready = []
    reader = threading.Thread(target=lambda: ready.append(server.stdout.readline()), daemon=True)
    reader.start()
    reader.join(READY_SECONDS)
    if not ready or "ready" not in ready[0]:
        server.kill()
        raise SystemExit("The daemon did not start")
    return server


def cpu(process):
    times = process.cpu_times()
    return times.user + times.system


def client(clients, op, ticket, polling):
    loop = clients.poll_logs if op == "follow" else clients.poll_job

    def run():
        try:
            if polling:
                loop(ticket)
            else:
                clients.follow(ticket, op)
        except OSError:
            with clients.lock:
                clients.failed += 1
            raise
    return run


def phase(home, daemon, targets, seconds, polling):
    clients = Clients(home)
    threads = [threading.Thread(target=client(clients, op, ticket, polling), daemon=True) for op, ticket in targets]
    for thread in threads:
        thread.start()
    # Let every client reach its steady state before measuring.
    time.sleep(1)
    reads, served, used = clients.reads, cpu(daemon), time.process_time()
    time.sleep(seconds)
    result = dict(reads=clients.reads - reads, daemon_cpu_seconds=round(cpu(daemon) - served, 3),
                  client_cpu_seconds=round(time.process_time() - used, 3))
    result.update(http_exchanges=2 * result["reads"], failed_clients=clients.failed)
    clients.stop.set()
    return threads, result


def measure(home, daemon, clients, seconds):
    running = submit(home, sys.executable, "-c", SLEEP)
    queued = [submit(home, sys.executable, "-c", "pass") for _ in range(clients - clients // 2)]
    targets = [("follow", running)] * (clients // 2) + [("wait", ticket) for ticket in queued]
    # The daemon's own service loop runs either way. Measure it without clients first.
    served = cpu(daemon)
    time.sleep(seconds)
    report = dict(no_clients=dict(daemon_cpu_seconds=round(cpu(daemon) - served, 3)))
    for name, polling in (("polling", True), ("held", False)):
        threads, report[name] = phase(home, daemon, targets, seconds, polling)
        if polling:
            for thread in threads:
                thread.join(READY_SECONDS)
    for ticket in (*queued, running):
        version = call(home, "owner", f"/v1/jobs/{ticket}")["version"]
        call(home, "owner", f"/v1/jobs/{ticket}/cancel", {"revision": version})
    for thread in threads:
        thread.join(READY_SECONDS)
    report["held"]["clients_finished_after_cancel"] = sum(not thread.is_alive() for thread in threads)
    return report


def main():
    options = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    options.add_argument("--clients", type=int, default=60)
    options.add_argument("--seconds", type=int, default=30)
    args = options.parse_args()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("OMQ_", "ORCA_"))}
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder) / "host"
        server = start(home, env)
        try:
            daemon = psutil.Process(server.pid)
            report = measure(home, daemon, args.clients, args.seconds)
        finally:
            server.terminate()
            server.wait(READY_SECONDS)
            server.stdout.close()
    print(json.dumps(dict(clients=args.clients, seconds=args.seconds, **report), indent=2))


if __name__ == "__main__":
    main()

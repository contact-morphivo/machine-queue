"""One service-owned supervisor per attempt. No database or project imports."""
from contextlib import ExitStack, suppress
from http.client import HTTPException
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import psutil

from . import BEAT_SECONDS, EXIT_FAILURE, LEASE_SECONDS, LOG_PAGE, PRIVATE_FOLDER, Fault, canonical
from .client import supervisor
from .config import private_write
from .containment import WINDOWS, contain
from .device import Device, activate, pump, run_windows
from .leases import receipt, scope
from .processes import background, spawn, stop, supervised

INHERIT = {"PATH", "USER", "LOGNAME", "HOME", "LANG", "LC_ALL", "TMP", "TEMP", "TMPDIR", "SYSTEMROOT",
           "COMSPEC", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PATHEXT", "WINDIR", "PROGRAMFILES"}
TRANSPORT_ERRORS = (OSError, HTTPException, Fault)
# MSBuild keeps idle worker nodes for later builds. A job's own nodes would hold its
# reservation after the build, and a node left by another program would run the job's
# compiler outside its process tree. No job can turn reuse back on.
ENFORCED = {"MSBUILDDISABLENODEREUSE": "1"}


def artifacts(home):
    return home / "logs"


def files(home, ticket, generation):
    return artifacts(home) / f"{ticket}-{generation}.log"


def receipt_file(home, ticket, generation):
    return files(home, ticket, generation).with_suffix(".result")


def discard(home, job):
    for attempt in range(1, job["attempt"] + 1):
        files(home, job["ticket"], attempt).unlink(missing_ok=True)
        receipt_file(home, job["ticket"], attempt).unlink(missing_ok=True)


def log_page(home, job, offset, limit=LOG_PAGE):
    result = bytearray()
    for attempt in range(1, job["attempt"] + 1):
        with suppress(FileNotFoundError):
            with files(home, job["ticket"], attempt).open("rb") as file:
                size = os.fstat(file.fileno()).st_size
                file.seek(min(size, offset))
                result.extend(file.read(limit - len(result)))
                offset = max(0, offset - size)
                if len(result) == limit:
                    break
    return bytes(result)


def log_size(home, job):
    """Retained log bytes of all attempts, the cursor space of `log_page`, from file metadata only."""
    total = 0
    for attempt in range(1, job["attempt"] + 1):
        with suppress(FileNotFoundError):
            total += files(home, job["ticket"], attempt).stat().st_size
    return total


def child_env(task, source):
    env = {k: v for k, v in source.items() if k.upper() in INHERIT}
    env.update(task["payload"].get("env", {}))
    env.update(ENFORCED)
    env.update(OMQ_HOME=task["home"], OMQ_CLIENT=task["principal"], OMQ_PROJECT=task["project"],
               OMQ_PARENT_TICKET=str(task["ticket"]), OMQ_PARENT_GENERATION=str(task["generation"]),
               OMQ_PARENT_HANDLE=scope(task["token"]))
    return env


def command(stream, windows=WINDOWS):
    data = stream.read()
    if data:
        spec = json.loads(data)
        try:
            os.chdir(spec["cwd"])
            descriptor = spec.get("console")
            if spec.get("light"):
                background(windows)
            if windows:
                return run_windows(spec["argv"], spec.get("env", {}), descriptor)
            if descriptor is not None:
                activate(descriptor)
            os.execvpe(spec["argv"][0], spec["argv"], spec.get("env", {}))
        except OSError as error:
            print("omq: command launch failed:", error.strerror, file=sys.stderr)
    return EXIT_FAILURE


def launch_runner(task):
    return spawn("_runner", task)


def gate(child, home, task, send=supervisor):
    # Register a blocked process before allowing any command to start.
    born = psutil.Process(child.pid).create_time()
    try:
        allowed = send(home, task, "start", pid=child.pid, born=born) == "run"
    except TRANSPORT_ERRORS:
        return False
    if allowed:
        spec = dict(task["payload"], env=child_env(task, os.environ), console=task.get("console"),
                    light=task.get("light", False))
        child.stdin.write(canonical(spec).encode())
    return allowed


def pulse(home, task, serial, at, send=supervisor):
    try:
        return at, send(home, task, "heartbeat", serial=serial) == "run"
    except TRANSPORT_ERRORS:
        return None, True


def follow(child, home, task, timer=time, group=None):
    last = timer.monotonic()
    born = psutil.Process(child.pid).create_time()
    serial = 0
    reason = None
    while True:
        complete = child.poll() is not None
        members = supervised(child.pid, born)
        if members == [] and not (group and group.active()):
            return reason
        now = timer.monotonic()
        serial += 1
        ack, running = pulse(home, task, serial, now)
        if ack is not None:
            last = ack
        if now - last >= LEASE_SECONDS:
            reason = "lease_lost"
        if not running or reason:
            stop(members or [])
            if group:
                group.terminate()
        if complete:
            timer.sleep(BEAT_SECONDS)
        else:
            with suppress(subprocess.TimeoutExpired):
                child.wait(timeout=BEAT_SECONDS)


def _execute(home, task, device, out):
    output = subprocess.PIPE if WINDOWS or device.publisher is None else subprocess.DEVNULL
    try:
        child = spawn("_exec", None, output, **device.options)
    except OSError:
        return EXIT_FAILURE, None
    device.transferred()
    with ExitStack() as context:
        try:
            group = context.enter_context(contain(child.pid, task["token"]))
        except Fault:
            child.stdin.close()
            return _wait(child), None
        return _run(child, home, task, device, out, group)


def _wait(child):
    if child.stdout is not None:
        child.stdout.close()
    return child.wait()


def _run(child, home, task, device, out, group):
    with child.stdin:
        started = gate(child, home, dict(task, console=device.descriptor))
    reason = None
    if started:
        with pump(home, task, device.publisher, child, out):
            reason = follow(child, home, task, group=group)
    else:
        return _wait(child), None
    return child.wait(), reason


def supervise(task):
    home = Path(task["home"])
    ticket, generation = task["ticket"], task["generation"]
    artifacts(home).mkdir(exist_ok=True, mode=PRIVATE_FOLDER)
    with files(home, ticket, generation).open("ab") as out:
        with Device(task.get("interactive")) as device:
            code, reason = _execute(home, task, device, out)
    result = receipt(task["token"], generation, code, int(time.time()), reason)
    private_write(receipt_file(home, ticket, generation), result)
    with suppress(*TRANSPORT_ERRORS):
        supervisor(home, task, "release", receipt=result)

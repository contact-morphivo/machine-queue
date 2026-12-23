"""Process identity and containment use creation times as well as PIDs."""
from contextlib import suppress
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import time
from functools import lru_cache
from types import SimpleNamespace

import psutil

from . import GIB, canonical

WINDOWS_DETACHED = 0x00000208  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
NICENESS = 19
GRACE_SECONDS = 1
PACKAGE_ROOT = Path(__file__).resolve().parent.parent


@lru_cache(maxsize=1)
def boot_id():
    return str(psutil.boot_time())


def clock():
    return SimpleNamespace(boot=boot_id(), now=int(time.time()), mono=time.monotonic())


def process(pid, born):
    try:
        handle = psutil.Process(pid)
        if handle.create_time() == born and handle.status() != psutil.STATUS_ZOMBIE:
            return handle
    except psutil.NoSuchProcess:
        return None


def lineage(caller, pid, born):
    try:
        current = psutil.Process(caller)
        return any(p.pid == pid and p.create_time() == born for p in [current, *current.parents()])
    except psutil.NoSuchProcess:
        return False


def group(pid, born, posix=os.name == "posix"):
    if not pid:
        return []
    root = process(pid, born)
    if root:
        with suppress(psutil.NoSuchProcess):
            return [root, *root.children(recursive=True)]
    # A POSIX session may retain a command's background children after the leader exits.
    members = []
    if posix:
        with suppress(psutil.NoSuchProcess):
            if psutil.Process(pid).create_time() != born:
                return []
        for p in psutil.process_iter():
            with suppress(ProcessLookupError, psutil.NoSuchProcess):
                if os.getsid(p.pid) == pid and p.status() != psutil.STATUS_ZOMBIE:
                    members.append(p)
    return members


def supervised(pid, born, members=group):
    try:
        return members(pid, born)
    except psutil.AccessDenied:
        return None


def committed_ram(members, requested):
    """Whole GiB already charged to this reservation by the OS free-memory sample."""
    if not requested or not members:
        return 0
    unique = 0
    for proc in {p.pid: p for p in members}.values():
        # A shared mapping can belong to another project. Never credit RSS,
        # inaccessible processes, a recycled PID or pages outside the request.
        with suppress(psutil.Error, OSError, AttributeError, NotImplementedError):
            if proc.is_running():
                unique += proc.memory_full_info().uss
            if unique >= requested * GIB:
                return requested
    return unique // GIB


def stop(members):
    for proc in reversed(members):
        # A denied signal leaves the process and its reservation for the next reconciliation.
        with suppress(psutil.NoSuchProcess, psutil.AccessDenied):
            proc.kill()


def bounded(argv, input=None, timeout=None, popen=subprocess.Popen, **options):
    """Run a short command whose answer arrives within `timeout` seconds, whatever its descendants do.
    Input and output pass through temporary files, so a descendant that inherited them cannot keep
    a pipe open. Only the direct child is awaited. At the limit it is killed with every descendant."""
    with tempfile.TemporaryFile() as source, tempfile.TemporaryFile() as sink:
        source.write(input or b"")
        source.seek(0)
        child = popen(argv, stdin=source, stdout=sink, stderr=subprocess.DEVNULL, **options)
        try:
            code = child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            with suppress(psutil.NoSuchProcess):
                stop([psutil.Process(child.pid), *psutil.Process(child.pid).children(recursive=True)])
            with suppress(subprocess.TimeoutExpired):
                child.wait(timeout=GRACE_SECONDS)
            raise
        sink.seek(0)
        return subprocess.CompletedProcess(argv, code, sink.read())


def _names(config, owned):
    human = {n.casefold() for n in config.get("human_processes", [])}
    conflicts = {n.casefold() for n in config.get("measurement_conflicts", [])}
    if not human and not conflicts:
        return False, []
    observed = {p.info["pid"]: (p.info["name"] or "").casefold()
                for p in psutil.process_iter(["pid", "name"]) if p.info["pid"] not in owned}
    return bool(human.intersection(observed.values())), [pid for pid, name in observed.items() if name in conflicts]


def monitor(config, owned):
    active, others = _names(config, owned)
    return dict(cpu=dict(logical=os.cpu_count() or 1, usage=psutil.cpu_percent()),
                free_ram_gb=psutil.virtual_memory().available // GIB,
                human_active=active, competing_pids=others)


def background(windows=os.name == "nt", current=psutil.Process, system=os):
    """The lowest CPU priority for this process and every program it starts: niceness 19,
    the Idle class on Windows and, where the OS offers it, the macOS background band.
    A refusal leaves the default priority and the command still runs."""
    with suppress(psutil.Error, OSError):
        current().nice(getattr(psutil, "IDLE_PRIORITY_CLASS", None) if windows else NICENESS)
    band = getattr(system, "PRIO_DARWIN_PROCESS", None)
    if band is not None:
        with suppress(OSError):
            system.setpriority(band, 0, system.PRIO_DARWIN_BG)


def detached(windows=os.name == "nt"):
    return {"creationflags": WINDOWS_DETACHED} if windows else {"start_new_session": True}


def executable(task):
    return [sys.executable, "-EB", "-m", "omq", task]


def spawn(task, launch, output=subprocess.DEVNULL, **options):
    child = subprocess.Popen(executable(task), stdin=subprocess.PIPE, stdout=output,
                             stderr=subprocess.STDOUT, cwd=PACKAGE_ROOT, **detached(), **options)
    if launch is not None:
        try:
            child.stdin.write(canonical(launch).encode())
        finally:
            child.stdin.close()
    return child

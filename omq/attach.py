"""Observer-side terminal relay. A lost attachment never replays input."""
from base64 import b64encode
from contextlib import contextmanager, suppress
from functools import partial
from http.client import HTTPException
import os
from queue import Empty, Queue
import select
import shutil
import sys
import threading
import time

from . import POLL_SECONDS, Fault, check
from .client import copy_page, exit_status
from .device import INPUT_END, WINDOWS

DETACH = b"\x1d"  # Ctrl+]
FRAME_SIZE = 8192


def next_bytes(fd):
    if select.select([fd], [], [], POLL_SECONDS)[0]:
        return os.read(fd, FRAME_SIZE)


def start_reader(fd):
    # select on Windows supports sockets only. Bound the outstanding pipe data.
    queue = Queue(maxsize=2)

    def read():
        with suppress(OSError):
            while True:
                data = os.read(fd, FRAME_SIZE)
                if not data:
                    break
                queue.put(data)
        queue.put(b"")

    def consume():
        with suppress(Empty):
            return queue.get(timeout=POLL_SECONDS)

    threading.Thread(target=read, daemon=True).start()
    return consume


@contextmanager
def keyboard(stream, windows=WINDOWS, pause=time.sleep):
    fd = stream.fileno()
    terminal = stream.isatty() and not windows
    if terminal:
        import termios
        import tty
        previous = termios.tcgetattr(fd)
        tty.setraw(fd)
    read = start_reader(fd) if windows else partial(next_bytes, fd)
    finished = False

    def keys():
        nonlocal finished
        if finished:
            pause(POLL_SECONDS)
            return None
        data = read()
        if data == b"":
            finished = True
            return INPUT_END
        return data

    try:
        yield keys
    finally:
        if terminal:
            termios.tcsetattr(fd, termios.TCSADRAIN, previous)


def shape():
    width, height = shutil.get_terminal_size()
    return dict(rows=height, cols=width)


def frame(data, auth, serial):
    return dict(auth, serial=serial, data=b64encode(data or b"").decode(), **shape())


def session(send, endpoint, out, auth, keys):
    offset = serial = 0
    while True:
        page = copy_page(send, endpoint, offset, out)
        offset = page["offset"]
        if page["finished"] and not page["data"]:
            return True
        if page["finished"]:
            continue
        data = keys()
        if data and DETACH in data:
            return False
        serial += 1
        try:
            send(endpoint + "/input", frame(data, auth, serial))
        except Fault:
            # The command may have exited between the read and the write.
            final = copy_page(send, endpoint, offset, out)
            if not final["finished"]:
                raise
            if not final["data"]:
                return True
            offset = final["offset"]


def _live(send, endpoint, job, out, err):
    generation = job["attempt"]
    key = send(endpoint + "/attach", dict(generation=generation))["key"]
    auth = dict(generation=generation, key=key)
    try:
        print("Attached. Ctrl+] disconnects without stopping the job.", file=err, flush=True)
        with keyboard(sys.stdin) as keys:
            return session(send, endpoint, out, auth, keys)
    finally:
        with suppress(OSError, Fault, HTTPException):
            send(endpoint + "/detach", auth)


def attach(send, ticket, out, err, pause=time.sleep):
    endpoint = f"/v1/jobs/{ticket}"
    job = send(endpoint)
    while job.get("state") in ("waiting", "granted"):
        pause(POLL_SECONDS)
        job = send(endpoint)
    if "outcome" in job:
        session(send, endpoint, out, None, None)
    else:
        check(job.get("interactive"), "This job has no console. Use omq logs --follow")
        if not _live(send, endpoint, job, out, err):
            return 0
    return exit_status(send(endpoint))

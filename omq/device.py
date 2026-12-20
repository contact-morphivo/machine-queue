"""The supervisor owns the console. No editor or client descriptor reaches the command."""
from contextlib import contextmanager, suppress
from http.client import HTTPException
import os
import struct
import subprocess
import threading

from . import Fault, LOG_PAGE, POLL_SECONDS, TIMEOUT
from .client import channel
from .console import decode
from .containment import WINDOWS

LOG_LIMIT = 16_777_216
TRUNCATED = b"\n[Machine Queue log limit reached. Further output discarded.]\n"
INPUT_END = b"\x04"


def terminal_pair(windows=WINDOWS):
    if windows:
        reader, writer = os.pipe()
        return writer, reader
    return os.openpty()


def terminal_inheritance(fd, windows=WINDOWS):
    if not windows:
        return fd, dict(pass_fds=(fd,))
    import msvcrt
    handle = msvcrt.get_osfhandle(fd)
    os.set_inheritable(fd, True)
    startup = subprocess.STARTUPINFO()
    startup.lpAttributeList = {"handle_list": [handle]}
    return handle, dict(startupinfo=startup)


class Device:
    def __init__(self, interactive):
        self.publisher = self.receiver = self.descriptor = None
        self.options = {}
        if interactive:
            self.publisher, self.receiver = terminal_pair()
            self.descriptor, self.options = terminal_inheritance(self.receiver)

    def __enter__(self):
        return self

    def transferred(self):
        if self.receiver is not None:
            os.close(self.receiver)
            self.receiver = None

    def __exit__(self, *exc):
        self.transferred()
        if self.publisher is not None:
            os.close(self.publisher)


def activate(fd):
    import fcntl
    import termios
    fcntl.ioctl(fd, termios.TIOCSCTTY, 0)
    for channel_fd in (0, 1, 2):
        os.dup2(fd, channel_fd)
    os.close(fd)


def run_windows(argv, env, descriptor):
    # Keep the registered bootstrap alive. A Windows exec can replace the PID.
    if descriptor is None:
        return subprocess.call(argv, env=env, stdin=subprocess.DEVNULL)
    import msvcrt
    fd = msvcrt.open_osfhandle(descriptor, os.O_RDONLY)
    try:
        return subprocess.call(argv, env=env, stdin=fd)
    finally:
        os.close(fd)


def capture(fd, output, limit=LOG_LIMIT, read=os.read):
    # Drain even after the cap. A full command pipe would stall the workload.
    with suppress(OSError):
        while True:
            data = read(fd, LOG_PAGE)
            if not data:
                return
            if limit >= 0:
                output.write(data[:limit])
                limit -= len(data)
                if limit < 0:
                    output.write(TRUNCATED)
                output.flush()


def redirect(fd, frame, windows=WINDOWS):
    if "rows" in frame and not windows:
        import fcntl
        import termios
        size = struct.pack("HHHH", frame["rows"], frame["cols"], 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, size)
    data = decode(frame.get("data", ""))
    while data:
        data = data[os.write(fd, data):]


def transmit(home, task, fd, stop, receive=channel):
    while not stop.wait(POLL_SECONDS):
        with suppress(Fault, HTTPException, OSError):
            redirect(fd, receive(home, task, "console"))


@contextmanager
def pump(home, task, fd, child, output):
    source = child.stdout.fileno() if child.stdout is not None else fd
    stop = threading.Event()
    streams = [threading.Thread(target=capture, args=(source, output), daemon=True)]
    if fd is not None:
        streams.append(threading.Thread(target=transmit, args=(home, task, fd, stop), daemon=True))
    for stream in streams:
        stream.start()
    try:
        yield
    finally:
        stop.set()
        for stream in streams:
            stream.join(timeout=TIMEOUT)
        if child.stdout is not None:
            child.stdout.close()

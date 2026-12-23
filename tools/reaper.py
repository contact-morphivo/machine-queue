"""End every process a test run started once the run is over, even when the run itself was killed.

    python tools/reaper.py MARKER          # waits for stdin to close
    python tools/reaper.py MARKER --now    # reaps at once

The test runner keeps the first form's stdin open while a suite runs. When it closes, because the
runner died, every process whose environment carries MACHINE_QUEUE_TEST_RUN=MARKER is given a
short grace period to exit and is then ended with its descendants. Job commands run with a scrubbed
environment, so they are found as descendants of a marked runner. The report is one JSON line.
"""
from contextlib import suppress
import json
import os
import sys

import psutil

VARIABLE = "MACHINE_QUEUE_TEST_RUN"
GRACE_SECONDS = 2


def marked(marker, processes=psutil.process_iter, own=os.getpid()):
    """Marked processes with their descendants. A process whose environment cannot be read is skipped."""
    found = {}
    for proc in processes():
        with suppress(psutil.Error, OSError):
            if proc.pid != own and proc.environ().get(VARIABLE) == marker:
                found[proc.pid] = proc
                found.update((child.pid, child) for child in proc.children(recursive=True))
    found.pop(own, None)
    return list(found.values())


def reap(marker, processes=psutil.process_iter, wait=psutil.wait_procs, grace=GRACE_SECONDS):
    """Give marked processes `grace` seconds, then kill the rest. Return the commands that outlived the run."""
    _, alive = wait(marked(marker, processes), timeout=grace)
    survivors = []
    for proc in alive:
        with suppress(psutil.Error, OSError):
            survivors.append(" ".join(proc.cmdline())[:200] or proc.name())
            proc.kill()
    wait(alive, timeout=grace)
    return survivors


def main(argv, stdin=sys.stdin, out=sys.stdout):
    if argv[1:] != ["--now"]:
        stdin.read()
    print(json.dumps(dict(survivors=reap(argv[0]))), file=out, flush=True)


if __name__ == "__main__":
    main(sys.argv[1:])

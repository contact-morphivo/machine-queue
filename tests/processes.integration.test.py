"""Real short commands whose descendants keep the inherited output open."""
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

import psutil
from omq.processes import GRACE_SECONDS, bounded

PYTHON = [sys.executable, "-B"]
HOLD_SECONDS = 60
# The parent starts a descendant that inherits stdout and holds it, records its PID,
# writes the answer and then either exits with 0 or waits as long as the descendant.
PARENT = """import subprocess, sys
held = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(%d)"], stdin=subprocess.DEVNULL,
                        stdout=sys.stdout, stderr=subprocess.DEVNULL)
open(sys.argv[1], "w").write(str(held.pid))
sys.stdout.buffer.write(b"a\\0b\\0")
sys.stdout.flush()
if sys.argv[2] == "wait":
    held.wait()
""" % HOLD_SECONDS


class Bounded(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.record = Path(directory.name) / "held.pid"

    def held(self):
        held = psutil.Process(int(self.record.read_text()))
        self.addCleanup(lambda: held.kill() if held.is_running() else None)
        return held

    def run_parent(self, mode, timeout):
        return bounded(PYTHON + ["-c", PARENT, str(self.record), mode], timeout=timeout)

    def test_a_command_that_holds_its_output_returns_at_the_limit_and_leaves_no_descendant(self):
        started = time.monotonic()
        with self.assertRaises(subprocess.TimeoutExpired):
            self.run_parent("wait", 1)
        self.assertLess(time.monotonic() - started, 1 + GRACE_SECONDS + 1)
        try:
            held = psutil.Process(int(self.record.read_text()))
        except psutil.NoSuchProcess:
            return
        self.assertEqual(psutil.wait_procs([held], timeout=GRACE_SECONDS)[1], [])

    def test_a_finished_command_answers_at_once_while_its_descendant_still_holds_the_output(self):
        started = time.monotonic()
        result = self.run_parent("exit", HOLD_SECONDS)
        self.assertLess(time.monotonic() - started, HOLD_SECONDS / 4)
        self.assertEqual((result.returncode, result.stdout), (0, b"a\0b\0"))
        self.assertTrue(self.held().is_running())

"""A killed test run must not leave the processes it started."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import uuid

import psutil
from reaper import GRACE_SECONDS, VARIABLE

PYTHON = [sys.executable, "-B"]
REAPER = str(Path(__file__).with_name("reaper.py"))
HOLD_SECONDS = 60
# A marked parent with a descendant whose environment no longer carries the marker, like a job command.
TREE = """import os, subprocess, sys
env = {k: v for k, v in os.environ.items() if k != %r}
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(%d)"], env=env)
open(sys.argv[1], "w").write(str(child.pid))
child.wait()
""" % (VARIABLE, HOLD_SECONDS)


class Lifeline(unittest.TestCase):
    def start(self, argv, **options):
        proc = subprocess.Popen(argv, **options)
        self.addCleanup(lambda: proc.poll() is None and proc.kill())
        return proc

    def test_closing_the_lifeline_ends_the_marked_tree_and_spares_everything_else(self):
        marker = str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as directory:
            record = Path(directory) / "child.pid"
            env = dict(os.environ, **{VARIABLE: marker})
            parent = self.start(PYTHON + ["-c", TREE, str(record)], env=env, start_new_session=os.name != "nt")
            bystander = self.start(PYTHON + ["-c", f"import time; time.sleep({HOLD_SECONDS})"])
            deadline = time.monotonic() + HOLD_SECONDS / 4
            while not record.exists() or not record.read_text():
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.05)
            child = psutil.Process(int(record.read_text()))
            self.addCleanup(lambda: child.is_running() and child.kill())
            lifeline = self.start(PYTHON + [REAPER, marker], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            started = time.monotonic()
            report, _ = lifeline.communicate(b"", timeout=HOLD_SECONDS / 4)
            self.assertLess(time.monotonic() - started, 2 * GRACE_SECONDS + HOLD_SECONDS / 6)
            self.assertIn(b"survivors", report)
            self.assertEqual(psutil.wait_procs([child], timeout=GRACE_SECONDS)[1], [])
            self.assertIsNotNone(parent.wait(timeout=GRACE_SECONDS))
            self.assertIsNone(bystander.poll())

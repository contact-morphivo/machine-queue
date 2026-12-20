"""The supervisor must stop its own provider on EOF without touching other services."""

import io
import runpy
import sys
import unittest
from pathlib import Path
from unittest.mock import patch


class ServiceTest(unittest.TestCase):
    def test_owner_pipe_and_invocation(self):
        wrapper = Path(__file__).with_name("service.py")
        provider = str(wrapper.parent / "stub.py")
        args = [str(wrapper), provider, "shell", "--host", "127.0.0.1"]
        # Use a fake thread and fake provider so the unit test runs without a port or subprocess.
        load = runpy.run_path
        with patch.object(sys, "argv", args), patch.object(sys, "path", list(sys.path)), \
                patch("runpy.run_path") as invoke, patch("threading.Thread") as thread, \
                patch("sys.stdin") as stream, patch("os._exit") as leave:
            stream.buffer = io.BytesIO(b"")
            seen = []
            invoke.side_effect = lambda *a, **k: seen.append(list(sys.argv))
            load(str(wrapper))
            self.assertEqual(seen, [[provider, "shell", "--host", "127.0.0.1"]])
            self.assertEqual(sys.path[0], str(wrapper.parent))
            invoke.assert_called_once_with(provider, run_name="__main__")
            thread.return_value.start.assert_called_once()
            self.assertTrue(thread.call_args.kwargs["daemon"])
            thread.call_args.kwargs["target"]()
            leave.assert_called_once_with(0)


if __name__ == "__main__":
    unittest.main()

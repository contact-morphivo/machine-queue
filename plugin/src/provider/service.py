"""Run the configured HTTP provider until the owning Orca worker closes the pipe."""
import os
from pathlib import Path
import runpy
import sys
import threading


def watch_owner():
    # An unexpected worker exit must not leave a server listening on the next reload.
    sys.stdin.buffer.read()
    os._exit(0)


sys.argv.pop(0)
sys.path.insert(0, str(Path(sys.argv[0]).parent))
threading.Thread(target=watch_owner, daemon=True).start()
runpy.run_path(sys.argv[0], run_name="__main__")

from pathlib import Path
import tempfile
from omq.config import initialize


def host(test, cores=8, ram=16, gpu=2):
    directory = tempfile.TemporaryDirectory()
    test.addCleanup(directory.cleanup)
    home = Path(directory.name) / "host"
    return home, initialize(home, cores, ram, gpu, 0)


def job(number, **values):
    row = dict(ticket=number, state="waiting", project_id="local", actor="owner", label="job", parent=None,
               queued=100, since=100, priority=0, exclusive=False, cores=1, gpu_slots=0, mem_gb=0, depends=[],
               attempt=0, attempt_limit=1, estimate_seconds=30, initial_seconds=30, version=1, window=False,
               **{"class": "job"})
    return dict(row, **values)


def actor(role="owner"):
    return {"role": role, "id": role, "projects": ["local"]}


def request(key="task", **values):
    return dict({"key": key, "name": "Useful work", "argv": ["work", "--quiet"], "cwd": str(Path.cwd())}, **values)


def clock():
    class Fake:
        now = 100
        mono = 10.0
        boot = "one"

        def advance(self, step):
            self.now += step
            self.mono += step
    return Fake()


def service(test):
    from unittest.mock import Mock
    from omq.engine import Engine
    from omq.store import Store
    home, config = host(test)
    store = Store(home)
    test.addCleanup(store.close)
    fake = clock()
    start = Mock(return_value=Mock(poll=Mock(return_value=None)))
    measure = Mock(return_value=dict(free_ram_gb=16, cpu={"logical": 8, "usage": 33},
                                     competing_pids=[], human_active=False))
    return Engine(home, config, store, lambda: fake, start, measure, Mock(return_value=[]), Mock())


def parent_proof(handle, ticket=1, generation=1, identity="owner"):
    """A nested submission's proof of the child scope `handle`, as the daemon receives it."""
    from omq import digest
    from omq.proofs import Parent, parent_proof as sign
    exchange = (identity, "c" * 22, "n" * 22, "POST", "/v1/jobs")
    return Parent(sign(digest(handle), *exchange, ticket, generation), *exchange)

"""Serialize decisions and grants. Execute no external command inside a transaction."""
from contextlib import contextmanager
import threading
from typing import NamedTuple

from . import EXIT_FAILURE, HISTORY_SIZE, NOT_FOUND, Fault
from . import admission, forecast, history, light, operations, processes, runner, transitions
from .console import Console
from .containment import windows_busy
from .policy import validate
from .runner import launch_runner
from .waits import Waits


class Look(NamedTuple):
    """What the operating system said about the running attempts. `facts` maps an attempt to its
    processes, or None when they cannot be trusted, and to the RAM they already hold."""
    facts: dict
    sample: dict


def _attempt(job):
    return job["ticket"], job["pid"], job["born"]


class Engine:
    def __init__(self, home, config, store, clock=processes.clock, launch=launch_runner, observe=processes.monitor,
                 members=processes.supervised, stop=processes.stop):
        validate(config)
        store.bind(config["machine"])
        self.home = home
        self.config = config
        self.store = store
        self.clock = clock
        self.launch = launch
        self.observe = observe
        self.members = members
        self.stop = stop
        self.runners = []
        self.sample = {}
        self.viewing = threading.Lock()
        self.view = None
        self.console = Console()
        self.waits = Waits()

    @contextmanager
    def tx(self):
        """A store transaction that wakes held reads once it commits a new event."""
        with self.store.tx():
            yield
            sequence = self.store.sequence()
        self.waits.publish(sequence)

    def mutate(self, actor, operation, body, ticket=None, recipes_only=False, parent=None):
        with self.tx():
            now = self.clock()
            if operation == "submit":
                return operations.submit(self.store, self.config, actor, body, now, recipes_only, parent=parent)
            if operation == "inventory":
                operations.inventory(self.store, actor, body, now.now)
                return {}
            if operation in operations.SETTINGS:
                return operations.configure(self.store, actor, operation, body, now.now)
            if operation in operations.EDITS:
                return operations.edit(self.store, actor, ticket, operation, body, now.now)
            raise Fault("Unknown operation", NOT_FOUND)

    def signal(self, ticket, key, operation, body):
        with self.tx():
            return transitions.signal(self.store, ticket, key, operation, body, self.clock())

    def _limits(self):
        state = self.store.settings()
        state["machine"] = self.config["machine"]
        if "long_exclusive_seconds" in self.config:
            state["long_exclusive_seconds"] = self.config["long_exclusive_seconds"]
        return admission.budget(self.config, state, self.sample)

    def snapshot(self):
        """Readers that ask together share one view. An event, a new sample or a new second replaces it."""
        with self.viewing:
            with self.store.lock:
                now = self.clock().now
                mark = self.store.sequence(), now, self.sample
                if self.view is None or self.view[0] != mark:
                    rows, limits = self.store.active(), self._limits()
                    recent, self.view = self.store.history(), None
                    limits["activity"] = self.store.activity(now)
            if self.view is None:
                history.annotate(rows, recent)
                self.view = mark, forecast.view(rows, limits, now, recent, mark[0])
            view = self.view[1]
        # A reader narrows these records to what its principal may see.
        return dict(view, status=dict(view["status"]), forecast=dict(view["forecast"]))

    def _look(self):
        """Inspect processes. It can take seconds, so clients must not wait for it."""
        with self.store.lock:
            leases = [(j, self.store.lease(j["ticket"])) for j in self.store.active() if j["state"] != "waiting"]
        now, facts, owned = self.clock(), {}, set()
        for job, lease in leases:
            members = self.members(job["pid"], job["born"])
            # If the boot clock moved, never signal a possibly unrelated process.
            # A matching live tree still holds its resources until disappearance.
            if members and lease["boot"] != now.boot:
                members = None
            owned.update(p.pid for p in members or [])
            facts[_attempt(job)] = members, self._charged(job, members)
        return Look(facts, self.observe(self.config, owned))

    @staticmethod
    def _charged(job, members):
        if light.unreserved(job):
            return processes.committed_ram(members, light.MEMORY_LIMIT_GB)
        return 0 if job["parent"] else processes.committed_ram(members, job["mem_gb"])

    def _settle(self, now, facts):
        stops = []
        committed = 0
        for original in reversed(self.store.active()):
            job = self.store.get(original["ticket"])
            operations.watch(self.store, job, now.now)
            if job["state"] == "waiting":
                continue
            if transitions.reconcile(self.store, job, now, self.home):
                continue
            members, charged = facts[_attempt(job)]
            if light.unreserved(job):
                # It reserves no memory, so the free-memory sample owes it nothing back.
                transitions.oversized(self.store, job, charged, now.now)
            else:
                committed += charged
            if transitions.lost(self.store, job, now):
                lease = self.store.lease(job["ticket"])
                if lease["boot"] == now.boot and windows_busy(lease["verifier"]):
                    members = None
                if transitions.reap(self.store, job, members, now):
                    stops.extend(members)
        return stops, committed

    def _plan(self, now):
        # Dependencies always have smaller tickets. Recover all completions first,
        # then propagate failure in submission order before selecting any new work.
        for job in self.store.active():
            if job["state"] == "waiting" and transitions.dependency_failed(self.store, job):
                transitions.cancel(self.store, job, "daemon", now.now)
        rows = self.store.active()
        self.console.prune(rows, now)
        live = {j["ticket"]: j for j in rows}
        active = [j for j in rows if j["state"] != "waiting"]
        waiting = [j for j in rows if j["state"] == "waiting"]
        for job in active:
            transitions.conflict(self.store, job, self.sample["competing_pids"], now.now)
        light.advance(self.store, active, now.now)
        light.restore(self.store, rows, now.now)
        limits = self._limits()
        choices, decision = admission.plan(active, waiting, limits, now.now)
        if decision.block != limits["block"]:
            self.store.put_block(decision.block, now.now)
        for ticket in decision.preempt:
            transitions.fence(self.store, live[ticket], "preempt", now.now)
        return [transitions.reserve(self.store, live[n], now, self.home, self.config["machine"]) for n in choices]

    def _start(self, task):
        try:
            self.runners.append(self.launch(task))
        except OSError:
            with self.tx():
                job = self.store.get(task["ticket"])
                if job["state"] == "granted" and job["attempt"] == task["generation"]:
                    transitions.complete(self.store, job, EXIT_FAILURE, self.clock().now)

    def _advance(self, look):
        """Settle and grant from one look, or None when an attempt started after it was taken."""
        with self.tx():
            if any(j["state"] != "waiting" and _attempt(j) not in look.facts for j in self.store.active()):
                return None
            now = self.clock()
            self._cleanup(now.now)
            stops, committed = self._settle(now, look.facts)
            self.sample = dict(look.sample, committed_ram_gb=committed)
            return stops, self._plan(now)

    def step(self):
        self.runners = [p for p in self.runners if p.poll() is None]
        # A command that starts during a look needs another one.
        result = self._advance(self._look()) or self._advance(self._look())
        if not result:
            # Commands keep starting. The last look holds the store, so none can start during it.
            with self.store.lock:
                result = self._advance(self._look())
        stops, tasks = result
        if stops:
            self.stop(stops)
        for task in tasks:
            self._start(task)

    def _cleanup(self, stamp):
        for job in self.store.retired(self.config.get("keep_logs", HISTORY_SIZE)):
            try:
                runner.discard(self.home, job)
            except OSError:
                continue
            self.store.pruned(job, stamp)

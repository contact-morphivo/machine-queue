"""Runtime notices use the attempt clock. Delivery cannot affect a grant."""
import sqlite3
import sys

from . import MINUTE, uncertainty

RETRY_DELAY = 30


def start(job):
    return job.get("attempt_since", job["since"])


def warning(job, now):
    if job["state"] != "running":
        return {}
    if not job["estimate_seconds"]:
        return dict(timing_alert="unestimated")
    upper = job.get("estimate_max_seconds") or uncertainty.expand(job, {})["estimate_max_seconds"]
    extra = now - start(job) - upper
    return dict(timing_alert="overdue", overdue_seconds=extra) if extra > 0 else {}


def _reference(job):
    last = job.get("runtime_notice", {})
    return last.get("interval_start", last.get("at", max(start(job), job.get("estimate_at", 0))))


def due(job, now, minutes):
    if not warning(job, now):
        return False
    last = job.get("runtime_notice", {})
    if last.get("uncertainty_seconds") != job.get("uncertainty_seconds"):
        last = {}
    retry = last.get("delivery") == "retry"
    if retry and now < last["at"] + RETRY_DELAY:
        return False
    if job["estimate_seconds"]:
        return not last or retry
    return now >= _reference(job) + minutes * MINUTE


def identity(job):
    return job["attempt"], start(job), job["estimate_seconds"], job.get("estimate_at"), job["uncertainty_seconds"]


class Alerts:
    """The service loop submits each due ticket once, even during slow delivery."""
    def __init__(self, engine, submit, send):
        self.machine = engine.config["machine"]
        self.store, self.clock = engine.store, engine.clock
        self.submit, self.send = submit, send
        self.pending = {}
        self.last = None

    def poll(self):
        now = self.clock().now
        if self.last == now:
            return
        self.last = now
        self.pending = {n: f for n, f in self.pending.items() if not f.done()}
        with self.store.lock:
            state = self.store.settings()
            jobs = self.store.active()
        for job in jobs:
            job.update(uncertainty.expand(job, state))
            ticket = job["ticket"]
            if ticket not in self.pending and due(job, now, state["reminder_minutes"]):
                self.pending[ticket] = self.submit(self._deliver, ticket, identity(job))

    def _current(self, ticket, expected):
        with self.store.lock:
            job = self.store.get(ticket)
            state = self.store.settings()
            job.update(uncertainty.expand(job, state))
            if identity(job) == expected and due(job, self.clock().now, state["reminder_minutes"]):
                return job

    def _deliver(self, ticket, expected):
        try:
            job = self._current(ticket, expected)
            if job is None:
                return
            elapsed = self.clock().now - start(job)
            status = self.send(self.machine, job, elapsed, lambda: self._current(ticket, expected) is not None)
            # Never keep a transaction open during CLI work. Re-read after delivery
            # to avoid overwriting changes to the job or acknowledging another attempt.
            with self.store.tx():
                current = self._current(ticket, expected)
                if current is not None:
                    stamp = self.clock().now
                    detail = dict(at=stamp, attempt=job["attempt"], delivery=status,
                                  estimate_seconds=job["estimate_seconds"], elapsed_seconds=elapsed,
                                  uncertainty_seconds=job["uncertainty_seconds"])
                    if status == "retry":
                        # A failed send delays the next attempt but does not start
                        # another reminder interval. Apply live edits to the old one.
                        detail["interval_start"] = _reference(current)
                    current = self.store.get(ticket)
                    current["runtime_notice"] = detail
                    self.store.refresh(current)
                    self.store.event(ticket, stamp, "daemon", "runtime_alert", detail)
        except sqlite3.Error:
            print("Runtime notification could not be recorded", file=sys.stderr)

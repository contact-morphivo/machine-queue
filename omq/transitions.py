"""Attempt state transitions. The caller owns the write transaction throughout."""
from math import isfinite

from . import CONFLICT, EXIT_FAILURE, Fault, check, fields, integer
from .config import read
from .leases import action, confirm, expired, grant, pulse, verify
from .light import MEMORY_LIMIT_GB, OVERSIZED
from .runner import receipt_file

ACTIVE = ("running", "granted")
STOPPING = ("fencing", "uncertain")
SIGNALS = {"start": ("pid", "born"), "heartbeat": ("serial",), "release": ("receipt",)}


def reserve(store, job, now, home, machine):
    token, lease = grant(job, now)
    ticket = job["ticket"]
    store.put_lease(ticket, lease)
    job["granted_at"] = now.now
    store.save(job, "granted", now.now, generation=job["attempt"])
    store.attempt(ticket, job["attempt"], prior(job))
    return dict(home=str(home), ticket=ticket, generation=job["attempt"], project=job["project_id"],
                machine=machine, principal=job["actor"], interactive=job.get("interactive", False),
                light=job.get("light", False), token=token, payload=store.payload(ticket))


def prior(job):
    return {k: job[k] for k in ("attempt", "pid", "born", "attempt_since", "granted_at", "state", "competing_pids",
                                "retry_state", "stop_reason", "retry_reason") if k in job}


def _start(store, job, lease, body, now):
    check(job["state"] == "granted" and not expired(lease, now), "Stale grant", CONFLICT)
    born = body.get("born")
    check(type(born) in (float, int) and isfinite(born) and born > 0, "Invalid process creation time")
    job.setdefault("started_at", now.now)
    job.pop("runtime_notice", None)
    job.update(pid=integer(body.get("pid"), 1), born=born, state="running", since=job["started_at"],
               attempt_since=now.now)
    if job["attempt"] > 1:
        job.pop("competing_pids", None)
        job["retry_state"] = "running"
    store.attempt(job["ticket"], job["attempt"], prior(job))
    store.save(job, "started", now.now, generation=job["attempt"])


def signal(store, ticket, key, operation, body, now):
    fields(body, ("generation", *SIGNALS[operation]))
    lease = store.lease(ticket)
    verify(lease, key, integer(body.get("generation"), 1))
    job = store.get(ticket)
    if operation == "start":
        _start(store, job, lease, body, now)
    elif operation == "release":
        result = fields(body.get("receipt"), ("generation", "exit_code", "proof", "ended_at", "reason"))
        check(confirm(lease, result), "Invalid completion", CONFLICT)
        _record_result(store, job, result, now)
    elif job["state"] not in STOPPING:
        check(job["state"] == "running", "Start not confirmed", CONFLICT)
        pulse(lease, now, body.get("serial"))
        store.put_lease(ticket, lease)
    return action(job)


def fence(store, job, why, stamp, actor="daemon"):
    if job["state"] in ACTIVE or (why == "cancel" and job.get("stop_reason") != why):
        job.update(state="fencing", stop_reason=why)
        store.save(job, "fencing", stamp, actor, reason=why)


def oversized(store, job, used, stamp):
    """Stop unreserved light work at MEMORY_LIMIT_GB. `used` is its verified unique memory in whole GiB."""
    if job["state"] == "running" and used >= MEMORY_LIMIT_GB:
        job["light_stopped"] = OVERSIZED
        fence(store, job, "memory", stamp)


def cancel(store, job, actor, stamp, reason="Parent no longer active"):
    children = [job]
    live = store.active()
    for parent in children:
        children.extend(j for j in live if j["parent"] == parent["ticket"])
    for row in reversed(children):
        row.update(cancelled_by=actor, cancel_at=stamp, cancel_reason=reason)
        if row["state"] == "waiting":
            store.event(row["ticket"], stamp, actor, "cancel", dict(reason=reason))
            store.finish(row, "cancelled", None, stamp)
        else:
            fence(store, row, "cancel", stamp, actor)


def conflict(store, job, others, stamp):
    if job.get("measurement") and others and job["state"] == "running":
        seen = job.get("competing_pids", [])
        if job.get("retry_state") != "contaminated" or not set(others).issubset(seen):
            job.update(retry_state="contaminated", retry_reason="Competing process", competing_pids=sorted(set(seen + others)))
            store.save(job, "contaminated", stamp, pids=others)


def _retry(store, job, now, reason):
    store.drop_lease(job["ticket"])
    job.update(state="waiting", since=now, retry_state="waiting", pid=0, born=None, retry_reason=reason)
    for field in ("stop_reason", "progress", "attempt_since"):
        job.pop(field, None)
    store.save(job, "retry", now, reason=reason)


def _fail(store, job, code, now):
    store.finish(job, "failed", code or EXIT_FAILURE, now)


def complete(store, job, code, now):
    children = [j for j in store.active() if j["parent"] == job["ticket"]]
    if children:
        fence(store, job, "expired", now)
        for child in children:
            cancel(store, child, "daemon", now)
        return
    reason = job.get("stop_reason")
    store.attempt(job["ticket"], job["attempt"], dict(prior(job), ended_at=now, exit_code=code))
    if reason == "cancel":
        store.finish(job, "cancelled", code, now)
    elif code is None or reason == "expired":
        store.finish(job, "unconfirmed", code, now)
    elif reason == "memory":
        _fail(store, job, code, now)
    elif reason == "preempt":
        _retry(store, job, now, "Preempted")
    elif job.get("retry_state") == "contaminated":
        if job["attempt"] < job["attempt_limit"]:
            _retry(store, job, now, job["retry_reason"])
        else:
            job["retry_state"] = "exhausted"
            _fail(store, job, code, now)
    else:
        store.finish(job, "failed" if code else "succeeded", code, now)


def _record_result(store, job, result, now):
    if result.get("reason") == "lease_lost":
        fence(store, job, "expired", now.now)
    complete(store, job, result["exit_code"], result.get("ended_at") or now.now)


def reconcile(store, job, now, home):
    path = receipt_file(home, job["ticket"], job["attempt"])
    if path.exists():
        try:
            result = read(path)
        except Fault:
            return False
        if confirm(store.lease(job["ticket"]), result):
            _record_result(store, job, result, now)
            return True
    return False


def lost(store, job, now):
    if expired(store.lease(job["ticket"]), now):
        fence(store, job, "expired", now.now)
    return job["state"] in STOPPING


def reap(store, job, members, now):
    if members is None:
        if job["state"] != "uncertain":
            job.update(state="uncertain")
            store.save(job, "uncertain", now.now)
    elif not members:
        # A supervisor may still be flushing the final page or signing a result.
        # A denied pre-start grant and an expired generation cannot still launch.
        if not job["pid"] or job.get("stop_reason") == "expired" or expired(store.lease(job["ticket"]), now):
            complete(store, job, None, now.now)
    return bool(members)


def dependency_failed(store, job):
    return any(store.get(n)["state"] in ("failed", "cancelled", "unconfirmed") for n in job["depends"])

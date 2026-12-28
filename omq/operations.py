"""Conditional user operations. The transport supplies authenticated principals."""
from . import (CONFLICT, FORBIDDEN, MAX_KEY, MAX_RAM, MAX_SETTING_MINUTES, MODES, PERCENT, TERMINAL, check,
               fields, integer, text)
from . import admission, blocks, uncertainty
from .leases import nested
from .light import classify
from .policy import can_end_manual, can_read, fingerprint, permit, priority, resolve
from .processes import lineage
from .transitions import cancel

GRACE_SECONDS = 90
SETTING_NAMES = {"reminder": "reminder_minutes", "uncertainty": "uncertainty_defaults"}
SETTINGS = ("mode", "headroom", "blocks", *SETTING_NAMES, "paused", "draining")
EDITS = ("estimate", "priority", "review", "cancel", "progress", "end-manual")


def submit(store, config, actor, body, now, recipes_only=False, related=lineage, parent=None):
    permit(actor, "submit")
    key = text(body.get("key"), MAX_KEY)
    check(not recipes_only or "recipe" in body, "Choose an approved recipe", FORBIDDEN)
    signature = fingerprint(body)
    prior = store.replay(actor["id"], key, signature)
    if prior:
        return prior
    job, payload = resolve(config, actor, body, now.now, recipes_only)
    machine = store.settings()
    uncertainty.initialize(job, body, machine)
    if "dispatchId" in job:
        job.update(owner_unconfirmed=True, trusted_dispatch=actor["role"] in ("owner", "orchestrator")
                   or actor.get("dispatch") == job["dispatchId"])
    for dependency in job["depends"]:
        check(can_read(actor, store.get(dependency)), "Dependency denied", FORBIDDEN)
    if "parent" in body:
        check(not body.get("detached"), "Nested work must stay attached")
        link = fields(body["parent"], ("ticket", "generation"))
        ticket = integer(link.get("ticket"), 1)
        nested(job, store.get(ticket), store.lease(ticket), link, body.get("client_pid"), now, parent, related)
    else:
        check(not machine["draining"], "Queue is draining", CONFLICT)
    classify(job, store.active())
    if not (job.get("light") or job.get("light_deferred")):
        over = admission.oversize(job, admission.budget(config, machine, {})["budget"])
        check(not over, over)
    store.insert(job, key, signature, payload)
    return job


def _current(body, version, previous=None):
    check(integer(body.get("revision"), 1) == version, "Stale revision. Read again", CONFLICT)
    check("previous" not in body or body["previous"] == previous, "Value changed. Read again", CONFLICT)


def _setting(key, value):
    if key == "uncertainty_defaults":
        return uncertainty.settings(value)
    if key == "blocks":
        return blocks.settings(value)
    if key == "reminder_minutes":
        integer(value, 1, MAX_SETTING_MINUTES)
    elif key == "mode":
        check(value in MODES, "Unknown mode")
    elif key == "headroom":
        fields(value, ("cpu_percent", "ram_gb"))
        integer(value.get("cpu_percent"), 0, PERCENT)
        integer(value.get("ram_gb"), 0, MAX_RAM)
    else:
        check(type(value) is bool, "Expected boolean setting")
    return value


def configure(store, actor, key, body, stamp):
    permit(actor, key)
    key = SETTING_NAMES.get(key, key)
    fields(body, (key, "revision", "previous"))
    state = store.settings()
    previous = state[key]
    _current(body, state["revision"], previous)
    state[key] = _setting(key, body.get(key))
    store.put_settings(state, actor["id"], key, stamp, previous)
    return state


def _progress(job, body):
    fields(body, ("generation", "done", "total", "stage", "revision"))
    check(job["state"] == "running" and integer(body.get("generation"), 1) == job["attempt"],
          "Inactive attempt", CONFLICT)
    previous = job.get("progress", {})
    total = integer(body.get("total"), 1)
    done = integer(body.get("done"), previous.get("done", 0), total)
    job["progress"] = dict(done=done, total=total)
    if "stage" in body:
        job["progress"]["stage"] = text(body["stage"])


def _review(job, body, actor, stamp):
    fields(body, ("answer", "question_revision", "revision"))
    review = job.get("review", {})
    check(review.get("state") == "pending" and review["revision"] == integer(body.get("question_revision"), 1),
          "No pending question for this revision", CONFLICT)
    check(body.get("answer") == "continue", "Confirm the worker conversation or cancel the job")
    review.update(state="resolved", resolved_at=stamp, resolved_by=actor["id"])


def _estimate(job, body, actor, stamp):
    fields(body, ("estimate_seconds", "source", "previous", "revision", "uncertainty", "previous_uncertainty"))
    check("estimate_seconds" in body, "Duration or explicit null required")
    value = body["estimate_seconds"]
    check(value is not None or actor["role"] in ("panel", "owner"), "Agents must supply an estimate in seconds")
    uncertainty.edit(job, body)
    job.update(estimate_seconds=None if value is None else integer(value, 1),
               estimate_author=actor["id"], estimate_at=stamp, estimate_source=text(body.get("source", "edited")))


def _stop_reason(operation, job, body):
    if operation == "cancel":
        fields(body, ("revision", "reason"))
        return text(body.get("reason", "Requested by operator"))
    fields(body, ("revision", "pid", "since"))
    # Unix timestamps already exceed the limit for user-supplied quantities.
    since = body.get("since")
    check(type(since) is int and since > 0, "Invalid start time")
    identity = integer(body.get("pid"), 1), since
    check(can_end_manual(job) and identity == (job["pid"], job["since"]), "Manual job changed", CONFLICT)
    return "Ended manual job from Orca"


def edit(store, actor, ticket, operation, body, stamp):
    permit(actor, operation)
    job = store.get(ticket)
    check(can_read(actor, job) or actor["role"] == "panel", "Access denied", FORBIDDEN)
    check(job["state"] not in TERMINAL, "Job already finished", CONFLICT)
    key = "estimate_seconds" if operation == "estimate" else operation
    previous = job.get(key)
    _current(body, job["version"], previous)
    if operation in ("cancel", "end-manual"):
        cancel(store, job, actor["id"], stamp, _stop_reason(operation, job, body))
        return job
    if operation == "priority":
        fields(body, ("priority", "previous", "revision"))
        check(job["state"] == "waiting", "Job already admitted", CONFLICT)
        job.update(priority=priority(actor, body.get("priority")), priority_at=stamp, priority_author=actor["id"])
    elif operation == "estimate":
        _estimate(job, body, actor, stamp)
    elif operation == "review":
        _review(job, body, actor, stamp)
    else:
        _progress(job, body)
    store.save(job, operation, stamp, actor["id"], old=previous, new=job[key])
    return job


def watch(store, job, stamp, ended=False):
    if job.get("orphan") or "dispatchId" not in job:
        return
    if ended or stamp - job.get("owner_seen", job["queued"]) >= GRACE_SECONDS:
        job.update(orphan=True, owner_unconfirmed=True)
        store.save(job, "orphan", stamp, dispatchId=job["dispatchId"])


def _record(store, job, seen, ended, stamp):
    if seen:
        changed = job.get("owner_unconfirmed", True)
        job.update(owner_seen=stamp, orphan=False, owner_unconfirmed=False)
        if changed:
            store.save(job, "owner_seen", stamp)
        else:
            store.refresh(job)
    else:
        if not job.get("owner_unconfirmed"):
            job.update(owner_unconfirmed=True)
            store.save(job, "owner_unconfirmed", stamp)
        watch(store, job, stamp, ended)


def inventory(store, actor, body, stamp):
    permit(actor, "inventory")
    fields(body, ("active", "ended"))
    check(all(isinstance(body.get(k), list) for k in ("active", "ended")), "Expected dispatch lists")
    current, ended = ({text(n, MAX_KEY) for n in body[k]} for k in ("active", "ended"))
    check(not current.intersection(ended), "Ambiguous dispatch state")
    for job in store.active():
        dispatch = job.get("dispatchId")
        if dispatch and (actor["role"] == "panel" or can_read(actor, job)):
            _record(store, job, dispatch in current, dispatch in ended, stamp)

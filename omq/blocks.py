"""Machine-wide work blocks. Admission and its forecast apply the same turn rules."""
from . import MAX_SETTING_MINUTES, MINUTE, TEN_MINUTES, fields, integer

EXCLUSIVE_MINUTES = 15
SHARED_MINUTES = 2 * TEN_MINUTES // MINUTE
DEFAULTS = dict(exclusive_minutes=EXCLUSIVE_MINUTES, shared_minutes=SHARED_MINUTES)
EXCLUSIVE, SHARED = "exclusive", "shared"
TURNS = {EXCLUSIVE: "Exclusive block", SHARED: "Shared block"}


def settings(value):
    fields(value, DEFAULTS)
    for key in DEFAULTS:
        integer(value.get(key), 1, MAX_SETTING_MINUTES)
    return value


def ordinary(job):
    """Manual work and children of running jobs go before any block and never open one."""
    return not job.get("manual") and not job["parent"]


def current(policy, active, waiting):
    """An empty queue starts a new series. Running exclusive work from an older daemon owns the first block."""
    if not active and not waiting:
        return None
    if policy.get("block"):
        return policy["block"]
    starts = [j["since"] for j in active if ordinary(j) and j["exclusive"]]
    return dict(phase=EXCLUSIVE, since=min(starts)) if starts else None


def end(block, policy):
    limits = policy.get("blocks", DEFAULTS)
    return block["since"] + limits[block["phase"] + "_minutes"] * MINUTE


def _exclusive_first(block, policy, first, now):
    if block["phase"] == SHARED:
        return now >= end(block, policy)
    # Never interrupt an overrun. Yield before a second job of unknown or excess length.
    estimate = first["estimate_seconds"]
    return bool(estimate) and now + estimate <= end(block, policy)


def arrange(ready, block, policy, now):
    """Group ordinary work by turn. A stable sort keeps the mode's order and waiting bonus in each group."""
    first = next((j for j in ready if ordinary(j) and j["exclusive"]), None)
    if not block or not first or all(j["exclusive"] for j in ready if ordinary(j)):
        return None
    preferred = _exclusive_first(block, policy, first, now)
    ready.sort(key=lambda j: ordinary(j) and j["exclusive"] != preferred)
    return preferred


def granted(block, policy, job, active, waiting, now):
    """The block after admitting `job`. Running work is never interrupted by a boundary."""
    if not ordinary(job):
        return block
    phase = block and block["phase"]
    if job["exclusive"]:
        # An elapsed block continues while no shared work waits, across any number of grants.
        return block if phase == EXCLUSIVE else dict(phase=EXCLUSIVE, since=now)
    if phase != EXCLUSIVE or active:
        return block
    turn = now >= end(block, policy) or any(ordinary(j) and j["exclusive"] for j in waiting)
    return dict(phase=SHARED, since=now) if turn else None


def boundary(block, policy, now):
    """The block's end as a forecast event while it lies ahead."""
    return [end(block, policy)] if block and end(block, policy) > now else []

"""Pure resource admission. Both the daemon and the forecast call choose()."""
from typing import NamedTuple
from . import MINUTE, PERCENT, PRIORITY_MODES, RESOURCES, MAX_INT, blocks, uncertainty
from .alerts import start
from .light import unreserved

AGE_STEP = 300
TIME_CREDIT = MINUTE
PROTECT_AFTER = 900
BUDGET_NAMES = ("CPU threads", "GB RAM", "GPU slots", "off-screen slots")
MEMORY = RESOURCES.index("mem_gb")
UNSETTLED = ("fencing", "uncertain")
PROTECTED = "Protecting a planned exclusive start"


class Decision(NamedTuple):
    ticket: object
    reasons: dict
    preempt: list
    block: object = None


class Round(NamedTuple):
    """One admission pass. `preferred` is the group a work block puts first, or None, and
    `gap` the release gap a backfill must end inside."""
    active: list
    waiting: list
    roots: list
    spare: tuple
    policy: dict
    now: int
    preferred: object
    gap: int


def budget(config, settings, sample):
    cap = config["capacity"]
    keep = settings["headroom"]
    floor = max(config.get("reserve_gb", 0), keep["ram_gb"])
    cores = cap["cores"] * (PERCENT - keep["cpu_percent"]) // PERCENT
    total = (cores, max(0, cap["mem_gb"] - floor), cap["gpu_slots"], config.get("offscreen_limit", MAX_INT))
    # Restore the verified part already in use before subtracting each full
    # reservation. The same baseline also projects capacity after jobs finish.
    before_grants = int(sample.get("free_ram_gb", cap["mem_gb"])) + sample.get("committed_ram_gb", 0)
    return dict(settings, **sample, budget=total, ram_floor_gb=floor,
                available=max(0, before_grants - floor))


def cost(job):
    return tuple(job[k] for k in RESOURCES) + (int(job.get("offscreen", False)),)


def fits(need, available):
    return all(n <= a for n, a in zip(need, available))


def _minus(have, used):
    return tuple(max(0, a - b) for a, b in zip(have, used))


def limit(active, policy):
    spare = policy["budget"]
    available = policy.get("available", MAX_INT)
    for row in active:
        if not row.get("parent"):
            spare = _minus(spare, cost(row))
            available -= row["mem_gb"]
    values = list(spare)
    values[MEMORY] = min(spare[MEMORY], max(0, available))
    return tuple(values)


def priority_bonus(job, mode, now):
    return 0 if mode == "strict" else max(0, now - job["queued"]) // AGE_STEP


def rank(job, mode, now, spare):
    age = priority_bonus(job, mode, now)
    priority = -job["priority"] - age
    ticket = job["ticket"]
    if mode in PRIORITY_MODES:
        return priority, ticket
    if now - job["queued"] >= PROTECT_AFTER:
        return 0, ticket
    if mode == "shortest":
        duration = job["estimate_seconds"]
        score = max(0, duration - age * TIME_CREDIT) if duration else float("inf")
        return 1, score, priority, ticket
    need = cost(job)
    fill = sum(min(a, n) / a for n, a in zip(need, spare) if a)
    return 1, -age, not fits(need, spare), -fill, priority, ticket


def _blocked(job, live, policy):
    if job.get("review", {}).get("state") == "pending":
        return "Waiting for a human response", []
    dependencies = [n for n in job["depends"] if n in live]
    if dependencies:
        return "Waiting for prerequisites", dependencies
    if job.get("measurement") and policy.get("competing_pids"):
        return "Waiting for an uncontested measurement", []
    if not job.get("manual_override") and not job["parent"]:
        if policy.get("paused") or policy.get("human_active"):
            return "paused", []
        if policy.get("free_ram_gb", MAX_INT) < policy.get("ram_floor_gb", 0):
            return "Keeping RAM free for the user", []


def _nested(job, active, live):
    parent = live.get(job["parent"])
    if not parent or parent["state"] != "running":
        return "Parent grant is not active", []
    spare = cost(parent)
    siblings = [j for j in active if j["parent"] == parent["ticket"]]
    for sibling in siblings:
        spare = _minus(spare, cost(sibling))
    if not fits(cost(job), spare):
        return "Waiting for a sibling", [j["ticket"] for j in siblings]


def _victims(roots, live):
    parents = {j["parent"] for j in live.values()}
    return [j["ticket"] for j in roots if j.get("restartable") and not j.get("manual", False)
            and j["state"] == "running" and j["ticket"] not in parents]


def _reserved(previous, roots, total):
    free = _minus(total, cost(previous))
    for row in roots:
        if row["ticket"] > previous["ticket"]:
            free = _minus(free, cost(row))
    return free


def oversize(job, total):
    """Why `job` cannot start under the present limits, or None. A child is charged to its parent."""
    if job["parent"] or fits(cost(job), total) or job.get("manual_override"):
        return None
    i = next(i for i, n in enumerate(cost(job)) if n > total[i])
    return f"Needs {cost(job)[i]} {BUDGET_NAMES[i]}. Queue limit {total[i]}"


def _interferes(job, previous, roots, total):
    return previous["exclusive"] or job["exclusive"] or not fits(cost(job), _reserved(previous, roots, total))


def declared_end(job, now):
    """The release time from the declared estimate alone. A running job never lends its margin."""
    estimate = job["estimate_seconds"]
    if estimate and job["state"] not in UNSETTLED:
        return (now if job["state"] == "waiting" else start(job)) + estimate


def release_gap(active, waiting, policy, now):
    """Seconds until running work is expected to end, or zero when an estimate is missing or exceeded."""
    ends = [declared_end(j, now) for j in active]
    if not ends or None in ends or min(ends) <= now:
        return 0
    if not policy.get("backfill", True) or any(j.get("manual") for j in waiting):
        return 0
    return max(ends) - now


def _within(job, gap, policy):
    estimate = job["estimate_seconds"]
    return bool(estimate) and estimate + uncertainty.expand(job, policy)["uncertainty_seconds"] < gap


def _ahead(job, earlier, gap, policy):
    """Waiters that reserve against `job`. A shared job ending, with its margin, strictly inside the
    release gap passes a waiting exclusive job. Waiters behind it that cannot end inside the gap hold nothing there."""
    passing = gap and not job["exclusive"] and _within(job, gap, policy)
    behind = False
    for previous in earlier:
        if passing and previous["exclusive"]:
            behind = True
        elif not behind or _within(previous, gap, policy):
            yield previous


def _order(job, previous, preferred):
    if preferred is not None and blocks.ordinary(previous) and job["exclusive"] != previous["exclusive"]:
        return blocks.TURNS[blocks.EXCLUSIVE if previous["exclusive"] else blocks.SHARED]
    return "Earlier reservation"


def _reason(job, state, earlier):
    roots, total = state.roots, state.policy["budget"]
    if roots and (job["exclusive"] or any(j["exclusive"] for j in roots)):
        return "Exclusive access", [j["ticket"] for j in roots]
    for previous in _ahead(job, earlier, state.gap, state.policy):
        if _interferes(job, previous, roots, total):
            return _order(job, previous, state.preferred), [previous["ticket"]]
    if not fits(cost(job), state.spare) and not job.get("manual_override"):
        return "Waiting for available resources", [j["ticket"] for j in roots]


def _candidates(live, waiting, active, policy, reasons):
    ready = []
    for job in waiting:
        over = oversize(job, policy["budget"])
        reason = _blocked(job, live, policy) or over and (over, [])
        if not reason and job["parent"]:
            reason = _nested(job, active, live)
        if reason:
            reasons[job["ticket"]] = reason
        else:
            ready.append(job)
    return ready


def _started(job, now):
    return dict(job, state="running", since=now, attempt_since=now)


def _protect(job, state, earlier):
    """Refuse a backfill that, by declared estimates, would move any planned exclusive start."""
    if not any(j["exclusive"] for j in earlier):
        return None
    quiet, now = dict(state.policy, backfill=False), state.now
    rest = [j for j in state.waiting if j["ticket"] != job["ticket"]]
    before = simulate(state.active, state.waiting, quiet, now, declared_end, until_quiet=True)
    after = simulate([*state.active, _started(job, now)], rest, quiet, now, declared_end, until_quiet=True)
    for row in rest:
        n = row["ticket"]
        if row["exclusive"] and n in before and after.get(n, (MAX_INT,))[0] > before[n][0]:
            return PROTECTED, [n]


def _wait(job, state, earlier):
    if not job["parent"]:
        return _reason(job, state, earlier) or _protect(job, state, earlier)


def _arrange(ready, active, waiting, policy, now):
    # Work that cannot start must not claim a turn, a release gap or a planned start from the rest.
    waiting = [j for j in waiting if not oversize(j, policy["budget"])]
    roots = [j for j in active if not j["parent"]]
    spare = limit(roots, policy)
    ready.sort(key=lambda j: (not bool(j["parent"]), not j.get("manual", False), rank(j, policy["mode"], now, spare)))
    block = blocks.current(policy, active, waiting)
    preferred = blocks.arrange(ready, block, policy, now)
    return block, Round(active, waiting, roots, spare, policy, now, preferred, release_gap(active, waiting, policy, now))


def choose(active, waiting, policy, now):
    live = {j["ticket"]: j for j in active + waiting}
    reasons = {}
    ready = _candidates(live, waiting, active, policy, reasons)
    block, state = _arrange(ready, active, waiting, policy, now)
    earlier = []
    for job in ready:
        reason = _wait(job, state, earlier)
        if not reason:
            rest = [j for j in ready if j is not job]
            return Decision(job["ticket"], reasons, [], blocks.granted(block, policy, job, active, rest, now))
        reasons[job["ticket"]] = reason
        earlier.append(job)
    requester = earlier and earlier[0].get("preempts")
    hold = policy.get("paused") or policy.get("human_active")
    return Decision(None, reasons, _victims(state.roots, live) if requester or hold else [], block)


def plan(active, waiting, policy, now):
    """Fill all slots one admission at a time, keeping input records unmodified.

    Light work starts first and at once. It holds nothing, so the rest of admission never sees it:
    no reservation, block, release gap or exclusive start waits for it."""
    chosen = [j["ticket"] for j in waiting if unreserved(j)]
    active = [j for j in active if not unreserved(j)]
    remaining = [j for j in waiting if not unreserved(j)]
    while True:
        decision = choose(active, remaining, policy, now)
        if decision.ticket is None:
            return chosen, decision
        policy = dict(policy, block=decision.block)
        row = next(j for j in remaining if j["ticket"] == decision.ticket)
        remaining.remove(row)
        active.append(_started(row, now))
        chosen.append(decision.ticket)


def simulate(active, waiting, policy, now, finish, until_quiet=False):
    """Replay admission on a copy. `finish(job, now)` gives a release time, or None while unknown.
    With `until_quiet` the replay stops once no exclusive job waits."""
    active, pending = list(active), {j["ticket"]: j for j in waiting}
    times = {j["ticket"]: (j["since"], finish(j, now)) for j in active}
    while pending and not (until_quiet and not any(j["exclusive"] for j in pending.values())):
        grants, decision = plan(active, list(pending.values()), policy, now)
        policy = dict(policy, block=decision.block)
        for ticket in grants:
            job = pending.pop(ticket)
            times[ticket] = (now, finish(job, now))
            active.append(_started(job, now))
        events = [times[j["ticket"]][1] for j in active] + blocks.boundary(decision.block, policy, now)
        now = min(filter(None, events), default=None)
        if now is None:
            break
        active = [j for j in active if times[j["ticket"]][1] != now]
    return times

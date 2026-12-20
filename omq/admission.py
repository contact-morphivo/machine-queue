"""Pure resource admission. Both the daemon and the forecast call choose()."""
from typing import NamedTuple
from . import MINUTE, PERCENT, PRIORITY_MODES, RESOURCES, MAX_INT

AGE_STEP = 300
TIME_CREDIT = MINUTE
PROTECT_AFTER = 900
BUDGET_NAMES = ("CPU threads", "GB RAM", "GPU slots", "off-screen slots")
MEMORY = RESOURCES.index("mem_gb")


class Decision(NamedTuple):
    ticket: object
    reasons: dict
    preempt: list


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


def _oversize(job, total):
    if not fits(cost(job), total) and not job.get("manual_override"):
        i = next(i for i, n in enumerate(cost(job)) if n > total[i])
        return f"Needs {cost(job)[i]} {BUDGET_NAMES[i]}. Queue limit {total[i]}", []


def _interferes(job, previous, roots, total):
    return previous["exclusive"] or job["exclusive"] or not fits(cost(job), _reserved(previous, roots, total))


def _reason(job, roots, spare, total, earlier):
    over = _oversize(job, total)
    if over:
        return over
    if roots and (job["exclusive"] or any(j["exclusive"] for j in roots)):
        return "Exclusive access", [j["ticket"] for j in roots]
    for previous in earlier:
        if _interferes(job, previous, roots, total):
            return "Earlier reservation", [previous["ticket"]]
    if not fits(cost(job), spare) and not job.get("manual_override"):
        return "Waiting for available resources", [j["ticket"] for j in roots]


def _candidates(live, waiting, active, policy, reasons):
    ready = []
    for job in waiting:
        reason = _blocked(job, live, policy)
        if not reason and job["parent"]:
            reason = _nested(job, active, live)
        if reason:
            reasons[job["ticket"]] = reason
        else:
            ready.append(job)
    return ready


def choose(active, waiting, policy, now):
    live = {j["ticket"]: j for j in active + waiting}
    roots = [j for j in active if not j["parent"]]
    reasons = {}
    ready = _candidates(live, waiting, active, policy, reasons)
    spare = limit(roots, policy)
    ready.sort(key=lambda j: (not bool(j["parent"]), not j.get("manual", False), rank(j, policy["mode"], now, spare)))
    earlier = []
    for job in ready:
        reason = None if job["parent"] else _reason(job, roots, spare, policy["budget"], earlier)
        if not reason:
            return Decision(job["ticket"], reasons, [])
        reasons[job["ticket"]] = reason
        if reason[1] or fits(cost(job), policy["budget"]):
            earlier.append(job)
    requester = earlier and earlier[0].get("preempts")
    hold = policy.get("paused") or policy.get("human_active")
    return Decision(None, reasons, _victims(roots, live) if requester or hold else [])


def plan(active, waiting, policy, now):
    """Fill all slots one admission at a time, keeping input records unmodified."""
    active, remaining = list(active), list(waiting)
    chosen = []
    while True:
        decision = choose(active, remaining, policy, now)
        if decision.ticket is None:
            return chosen, decision
        row = next(j for j in remaining if j["ticket"] == decision.ticket)
        remaining.remove(row)
        active.append(dict(row, state="running"))
        chosen.append(decision.ticket)

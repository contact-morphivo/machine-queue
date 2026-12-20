"""Read model. Project the same choices as live admission over a private copy."""
from collections import defaultdict
from math import ceil

from . import MODES, PRIORITY_MODES, TEN_MINUTES, uncertainty
from .admission import plan, priority_bonus
from .alerts import start, warning
from .policy import can_end_manual

LONG_WAIT = TEN_MINUTES


def remaining(job, now):
    if job.get("retry_state") in ("contaminated", "waiting"):
        return None
    spent = 0 if job["state"] == "waiting" else max(0, now - start(job))
    estimate = job["estimate_seconds"]
    progress = job.get("progress")
    if not estimate and progress and progress["done"]:
        estimate = ceil(spent * progress["total"] / progress["done"])
    if estimate:
        return estimate - spent


def _end(job, now, endpoint):
    left = remaining(job, now)
    if left is None or job["state"] in ("fencing", "uncertain"):
        return None
    if endpoint:
        # Use the same admission ranking for each scenario, varying only the release time.
        return now + max(0, left + job[endpoint] - job["estimate_seconds"])
    return now + left if left > 0 else None


def _simulate(active, waiting, limits, now, endpoint=None):
    active = list(active)
    pending = {j["ticket"]: j for j in waiting}
    elapsed = {j["ticket"]: (j["since"], _end(j, now, endpoint)) for j in active}
    while pending:
        grants, _ = plan(active, list(pending.values()), limits, now)
        for ticket in grants:
            job = pending.pop(ticket)
            elapsed[ticket] = (now, _end(job, now, endpoint))
            active.append(dict(job, state="running"))
        ends = [elapsed[j["ticket"]][1] for j in active]
        earliest = min(filter(None, ends), default=None)
        if earliest is None:
            break
        now = earliest
        active = [j for j in active if elapsed[j["ticket"]][1] != now]
    return elapsed


def _relative(active, waiting, limits, now):
    roots = [j["ticket"] for j in active if not j["parent"]]
    pending = [dict(j, depends=[n for n in j["depends"] if n not in roots]) for j in waiting]
    plan_after = _simulate([], pending, limits, now)
    for job in waiting:
        start, end = plan_after.get(job["ticket"], (None, None))
        if start is not None:
            job["relative_start_seconds"] = start - now
        if end is not None:
            job["relative_end_seconds"] = end - now
    ends = [j.get("relative_end_seconds") for j in waiting]
    return dict(relative_after=roots, relative_seconds=max(ends) if ends and all(ends) else None)


def _blocked(live, limits):
    return limits.get("paused") or limits.get("human_active") or any(j["parent"] for j in live)


def _times(active, pending, limits, now):
    if _blocked(active + pending, limits):
        return {}, {}
    times = _simulate(active, pending, limits, now)
    if active and pending and not any(end for _, end in times.values()) and len(times) == len(active):
        return times, _relative(active, pending, limits, now)
    return times, {}


def _long_groups(exclusive, threshold):
    groups = defaultdict(list)
    for job in exclusive:
        if job.get("dispatchId") and (job["estimate_seconds"] or 0) >= threshold:
            groups[job["dispatchId"]].append(job["ticket"])
    return [dict(dispatchId=k, tickets=ids) for k, ids in groups.items() if len(ids) > 1]


def _exclusive(jobs, now, threshold):
    exclusive = [j for j in jobs if j["exclusive"] and not j["parent"]]
    times = {j["ticket"]: max(0, remaining(j, now) or 0) for j in exclusive}
    measurements = [j["ticket"] for j in exclusive if j.get("measurement")]
    return dict(exclusive_seconds=sum(times.values()), unknown_exclusive=list(times.values()).count(0),
                measurement_seconds=sum(times[n] for n in measurements),
                unknown_measurements=[n for n in measurements if not times[n]],
                long_exclusive=_long_groups(exclusive, threshold))


def _stages(live, waiting, times):
    groups = defaultdict(list)
    for job in live:
        start, end = times.get(job["ticket"], (None, None))
        job.update(estimated_start=start, estimated_end=end)
        if job["state"] == "waiting" and start is not None:
            groups[start].append(job["ticket"])
    return [groups[t] for t in sorted(groups)] if len(waiting) == sum(map(len, groups.values())) else []


def _durations(live, active, now):
    for job in active:
        job.update(warning(job, now))
    return dict(missing_estimates=[j["ticket"] for j in live if not j["estimate_seconds"]],
                overdue=[j["ticket"] for j in active if j.get("timing_alert") == "overdue"])


def _range(active, waiting, limits, now, summary):
    live = active + waiting
    summary.update(forecast_min_seconds=None, forecast_max_seconds=None)
    if live and (_blocked(live, limits) or summary["missing_estimates"] or summary["overdue"]):
        return
    spans = []
    for endpoint in ("estimate_min_seconds", "estimate_max_seconds"):
        times = _simulate(active, waiting, limits, now, endpoint)
        ends = [end for _, end in times.values() if end is not None]
        if len(ends) != len(live):
            return
        spans.append(max(ends, default=now) - now)
    if summary["forecast_seconds"] is not None:
        spans.append(summary["forecast_seconds"])
    summary.update(forecast_min_seconds=min(spans), forecast_max_seconds=max(spans))


def projection(active, waiting, limits, now):
    live = active + waiting
    for job in live:
        job.update(uncertainty.expand(job, limits))
    times, extra = _times(active, waiting, limits, now)
    groups = _stages(live, waiting, times)
    ends = [j["estimated_end"] for j in live]
    finish = max(ends) if ends and all(ends) else None
    start = min((j["estimated_start"] for j in waiting if not j["exclusive"] and j["estimated_start"] is not None),
                default=None)
    summary = dict(sampled_at=now, mode=limits["mode"], forecast_end=finish,
                   forecast_seconds=max(ends, default=now) - now if all(ends) else None,
                   first_shared_start=start, first_shared_in_seconds=start - now if start is not None else None,
                   **_durations(live, active, now),
                   **extra, **_exclusive(live, now, limits.get("long_exclusive_seconds", LONG_WAIT)))
    _range(active, waiting, limits, now, summary)
    return summary, groups


def cycles(links):
    """Iterative DFS, including self-loops and long dependency chains."""
    done, found = set(), []
    for root in links:
        path, positions = [], {}
        stack = [(root, False)]
        while stack:
            ticket, leaving = stack.pop()
            if leaving:
                positions.pop(path.pop())
                done.add(ticket)
            elif ticket in positions:
                found.append(path[positions[ticket]:] + [ticket])
            elif ticket not in done:
                positions[ticket] = len(path)
                path.append(ticket)
                stack.append((ticket, True))
                stack.extend((n, False) for n in reversed(links.get(ticket, [])))
    return found


def _problems(job, now):
    ticket = job["ticket"]
    if job["state"] == "waiting" and now - job["queued"] > LONG_WAIT:
        yield dict(type="long_wait", tickets=[ticket])
    if job.get("orphan"):
        yield dict(type="orphan", tickets=[ticket], message="Worker assignment no longer confirmed")
    if job["state"] == "uncertain":
        yield dict(type="unconfirmed", tickets=[ticket], message="Execution needs reconciliation")


def graph(active, waiting, reasons, now):
    links, edges, alerts = {}, [], []
    for job in active + waiting:
        n = job["ticket"]
        children = [j["ticket"] for j in active + waiting if j["parent"] == n]
        reason, blockers = reasons.get(n, ("", children))
        job.update(why=reason, waits_for=blockers, elapsed_seconds=max(0, now - job["since"]),
                   pid=job.get("pid", 0), alive=job["state"] != "uncertain", can_end_manual=can_end_manual(job))
        links[n] = blockers
        alerts.extend(_problems(job, now))
        for other in blockers:
            logical = other in job["depends"] or other in children
            edges.append({"from": n, "to": other, "kind": "logical" if logical else "order",
                          "reason": reason or "Waiting for a child job"})
    loops = cycles(links)
    alerts.extend(dict(type="cycle", tickets=loop) for loop in loops)
    return dict(edges=edges, cycles=loops), alerts


def _waiting(rows, mode, now):
    waiting = [dict(j) for j in rows if j["state"] == "waiting"]
    if mode in PRIORITY_MODES:
        for job in waiting:
            if not job.get("manual"):
                bonus = priority_bonus(job, mode, now)
                job.update(priority_bonus=bonus, effective_priority=job["priority"] + bonus)
    return waiting


def view(rows, limits, now, history, seq):
    active = [dict(j) for j in rows if j["state"] != "waiting"]
    waiting = _waiting(rows, limits["mode"], now)
    _, decision = plan(active, waiting, limits, now)
    graph_data, problems = graph(active, waiting, decision.reasons, now)
    summary, groups = projection(active, waiting, limits, now)
    status = {**limits, **summary, "sequence": seq, "rules": 1, "queue_cores": limits["budget"][0],
              "scheduling_modes": list(MODES),
              "paused": bool(limits.get("paused") or limits.get("human_active")),
              "pause_reason": "Human activity" if limits.get("human_active") else
              ("Operator pause" if limits.get("paused") else "")}
    reviews = [dict(j["review"], id=str(j["ticket"]), ticket=j["ticket"],
                    **({"dispatchId": j["dispatchId"]} if j.get("dispatchId") else {}))
               for j in waiting if j.get("review", {}).get("state") == "pending"]
    return dict(status=status, jobs=dict(running=active, waiting=waiting), graph=graph_data,
                problems=problems, forecast=summary, projected=groups, reviews=reviews, history=history)

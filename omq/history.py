"""Read-only evidence for an agent. Never rewrite a queued estimate implicitly."""
from collections import Counter
from math import ceil
from statistics import median

from . import DEFAULT_PROJECT, DEFAULT_TYPE, FORBIDDEN, PERCENT, REFERENCE_TOLERANCE, RESOURCES, TERMINAL, check, fields, integer, text
from .policy import resources

MIN_SAMPLES = 3
MATCH = ("project_id", "class", "profile", "policy_version", "exclusive", *RESOURCES)
HOUR = 3600
HOURS_PER_DAY = 24
DAY = HOURS_PER_DAY * HOUR


def activity(rows, now):
    """Summarize one rolling day of terminal tickets. A retry is still one ticket."""
    counts = Counter()
    hourly = [0] * HOURS_PER_DAY
    waits, errors = [], []
    slower = retried = 0
    hits = []
    for row in rows:
        counts[row["outcome"]] += 1
        if row["outcome"] != "succeeded":
            continue
        hourly[-1 - (now - row["ended_at"]) // HOUR] += 1
        waits.append(row["wait_seconds"])
        retried += row["attempt"] > 1
        if row.get("within_initial_estimate") is not None:
            hits.append(row["within_initial_estimate"])
        original = row.get("initial_seconds")
        if original:
            delta = row["runtime_seconds"] - original
            errors.append(abs(delta) * PERCENT / original)
            slower += delta > 0
    return dict(sampled_at=now, hourly=hourly, retried=retried, tolerance_percent=REFERENCE_TOLERANCE,
                interval_hits=sum(hits), interval_samples=len(hits),
                samples=len(errors), slower=slower, within=sum(e <= REFERENCE_TOLERANCE for e in errors),
                median_error_percent=round(median(errors), 1) if errors else None,
                median_wait_seconds=round(median(waits)) if waits else None,
                **{outcome: counts[outcome] for outcome in TERMINAL})


def comparable(row, target, scale=False):
    if row["outcome"] != "succeeded" or row["attempt"] != 1 or row["runtime_seconds"] <= 0:
        return False
    if row.get("competing_pids") or row["parent"] or any(row.get(k) != target.get(k) for k in MATCH):
        return False
    return bool(row.get("size")) if scale else row.get("size") == target.get("size")


def _target(config, actor, body):
    fields(body, ("project", "type", "profile", "size", "scale", "exclusive", *RESOURCES))
    project_id = text(body.get("project", DEFAULT_PROJECT))
    project = config["projects"].get(project_id)
    check(project and (actor["role"] == "owner" or project_id in actor["projects"]), "Project denied", FORBIDDEN)
    kind = text(body.get("type", DEFAULT_TYPE))
    rule = project["types"].get(kind)
    check(rule is not None, "Unknown job type")
    check(type(body.get("exclusive", False)) is bool, "Invalid access")
    return dict(project_id=project_id, policy_version=project["version"], profile=text(body.get("profile")),
                size=integer(body["size"], 1) if "size" in body else None,
                exclusive=body.get("exclusive", False) or rule.get("access") in ("window", "exclusive"),
                **{"class": kind}, **resources(body, rule, config["capacity"]))


def suggest(config, actor, body, rows):
    target = _target(config, actor, body)
    scale = body.get("scale", False)
    check(type(scale) is bool and (not scale or target["size"]), "Scaling requires a target size")
    return _evidence(target, rows, scale)


def annotate(jobs, rows):
    for job in jobs:
        if job.get("profile"):
            result = _evidence(job, rows, False)
            if result["seconds"]:
                job.update(history_seconds=result["seconds"], history_samples=result["count"])


def _evidence(target, rows, scale):
    size = target.get("size")
    matches = [r for r in rows if comparable(r, target, scale)]
    result = dict(source="history", count=len(matches), tickets=[r["ticket"] for r in matches],
                  seconds=None, per_unit=None, low=None, high=None, scaled=scale)
    if len(matches) >= MIN_SAMPLES:
        times = [r["runtime_seconds"] * size / r["size"] if scale else r["runtime_seconds"] for r in matches]
        seconds = median(times)
        result.update(seconds=ceil(seconds), low=ceil(min(times)), high=ceil(max(times)),
                      per_unit=seconds / size if size else None)
    return result

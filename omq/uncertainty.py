"""The host owns runtime intervals. Estimates always describe one attempt."""
import re

from . import CONFLICT, MINUTE, PERCENT, REFERENCE_TOLERANCE, check, fields, integer

DEFAULTS = dict(percent=REFERENCE_TOLERANCE, minimum_seconds=MINUTE // 2)
PATTERN = r"(?:(?:0|[1-9][0-9]?|100)%|(?:0|[1-9][0-9]{0,8})s)"
HELP = ("Optional margin on each side of the estimate, e.g. 30% or 40s. Use an integer from 0 to 100 "
        "for percent or whole seconds. A runtime alert fires only beyond the upper bound.")


def settings(value):
    fields(value, DEFAULTS)
    integer(value.get("percent"), 0, PERCENT)
    integer(value.get("minimum_seconds"))
    return value


def validate(estimate, spec):
    if spec is not None:
        check(estimate and isinstance(spec, str) and re.fullmatch(PATTERN, spec), "Provide an estimate. " + HELP)
    return spec


def _seconds(estimate, spec, defaults):
    if not estimate:
        return None
    if spec and spec.endswith("s"):
        return int(spec[:-1])
    percent = int(spec[:-1]) if spec else defaults["percent"]
    return max(0 if spec else defaults["minimum_seconds"], (estimate * percent + PERCENT - 1) // PERCENT)


def interval(estimate, spec, defaults=DEFAULTS):
    margin = _seconds(estimate, spec, defaults)
    return dict(uncertainty=spec, uncertainty_seconds=margin,
                estimate_min_seconds=max(0, estimate - margin) if estimate else None,
                estimate_max_seconds=estimate + margin if estimate else None)


def expand(job, machine):
    return interval(job["estimate_seconds"], job.get("uncertainty"), machine.get("uncertainty_defaults", DEFAULTS))


def initialize(job, body, machine):
    spec = validate(job["estimate_seconds"], body.get("uncertainty"))
    job.update(uncertainty=spec, initial_uncertainty=spec)
    job["initial_uncertainty_seconds"] = expand(job, machine)["uncertainty_seconds"]


def edit(job, body):
    estimate = body["estimate_seconds"]
    current = job.get("uncertainty")
    check(body.get("previous_uncertainty", current) == current, "Estimate margin changed. Read again", CONFLICT)
    updated = validate(estimate, body.get("uncertainty", current if estimate else None))
    if estimate != job["estimate_seconds"] or updated != current:
        job.pop("runtime_notice", None)
    job["uncertainty"] = updated


def record(job, now, defaults):
    """Keep the original margin even if an operator later changes the host defaults."""
    latest = interval(job["estimate_seconds"], job.get("uncertainty"), defaults)
    start = job.get("attempt_since", job.get("started_at"))
    elapsed = max(0, now - start) if start is not None else None

    def inside(target, margin):
        if elapsed is not None and margin is not None:
            return abs(elapsed - target) <= margin

    return dict(latest, attempt_runtime_seconds=elapsed,
                within_initial_estimate=inside(job.get("initial_seconds"), job.get("initial_uncertainty_seconds")),
                within_estimate=inside(job["estimate_seconds"], latest["uncertainty_seconds"]))

"""Light work: short one-process steps that start at once, reserve nothing and run at the lowest CPU priority."""
from . import TEN_MINUTES
from .alerts import start

LIGHT_SECONDS = TEN_MINUTES // 2
LIGHT_LIMIT = 6
# The most a light job may declare. Anything larger is ordinary work.
LIGHT_RESOURCES = dict(cores=2, mem_gb=2, gpu_slots=0)
# A running light job that holds this much unique memory is stopped, since admission never counted it.
MEMORY_LIMIT_GB = 2 * LIGHT_RESOURCES["mem_gb"]
OVERSIZED = (f"Light work held {MEMORY_LIMIT_GB} GiB of RAM, more than it may use without a reservation. "
             "Submit it as ordinary work with the RAM it needs")
FULL = f"{LIGHT_LIMIT} light jobs already run; it turns light again when a slot frees"


def unreserved(job):
    """A light job holds no reservation until it runs past LIGHT_SECONDS."""
    return job.get("light") is True and not job.get("light_converted")


def _refusal(job, active):
    if job["parent"] or job["depends"] or "review" in job:
        return "Light work starts at once, so it cannot be nested, wait for prerequisites or ask for a review"
    if job["exclusive"] or job["window"] or job.get("offscreen"):
        return "Exclusive, manual, window and off-screen work is never light"
    if any(job[key] > limit for key, limit in LIGHT_RESOURCES.items()):
        return "Light work reserves at most {cores} cores, {mem_gb} GB of RAM and no GPU".format(**LIGHT_RESOURCES)
    if not 0 < (job["estimate_seconds"] or 0) <= LIGHT_SECONDS:
        return f"Light work needs an estimate of at most {LIGHT_SECONDS} seconds"
    if sum(map(unreserved, active)) >= LIGHT_LIMIT:
        return FULL


def classify(job, active):
    """Decide at submission. A refused request becomes ordinary work and records why. A request
    refused only because every light slot is taken is deferred: it may still turn light later."""
    reason = job.get("light") and _refusal(job, active)
    if reason:
        job.update(light=False, light_declined=reason)
        if reason == FULL:
            job["light_deferred"] = True


def restore(store, rows, stamp):
    """Return deferred tickets to the light class once a slot frees. Each keeps its ticket,
    submission time and priority. While a manual job or a measurement runs, they keep waiting."""
    if any(j["state"] != "waiting" and (j.get("manual") or j.get("measurement")) for j in rows):
        return
    for job in rows:
        if job["state"] == "waiting" and job.get("light_deferred") and not job["attempt"] and \
                not _refusal(dict(job, light=True), rows):
            job.update(light=True, light_deferred=False)
            job.pop("light_declined")
            store.save(job, "light_restored", stamp)


def _note(store, job, field, other, stamp):
    seen = job.get(field, [])
    if other["ticket"] not in seen:
        job[field] = [*seen, other["ticket"]]
        store.save(job, field, stamp, ticket=other["ticket"])


def advance(store, active, stamp):
    """Turn overdue light work into ordinary work and record which exclusive jobs it ran beside."""
    running = [j for j in active if j["state"] == "running"]
    exclusive = [j for j in running if j["exclusive"]]
    for job in running:
        if not job.get("light"):
            continue
        if unreserved(job) and stamp - start(job) >= LIGHT_SECONDS:
            job["light_converted"] = True
            store.save(job, "light_converted", stamp)
        for other in exclusive:
            _note(store, job, "overlapped", other, stamp)
            _note(store, other, "light_overlap", job, stamp)

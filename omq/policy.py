"""Resolve authenticated project data once. Never infer policy from a display label."""
from pathlib import Path
import re

from . import (DEFAULT_PROJECT, DEFAULT_TYPE, FORBIDDEN, MAX_KEY,
               RESOURCES, check, digest, canonical, fields, integer, text)
from .job_text import REASON_HELP, exclusive_reason, job_text

PRIORITY_LIMIT = 9
OPERATOR_LIMIT = 99
MAX_DEPENDENCIES = 256
MAX_ATTEMPTS = 10
MAX_PATH = 16_384
FLAGS = ("measurement", "offscreen", "restartable", "preempts", "light")
OWNER_FIELDS = ("task", "session", "worktree", "branch", "workspace", "environment")
EXECUTION_FIELDS = ("argv", "env", "cwd")
SUBMISSION = ("key", "name", "description", "project", "type", "profile", "size", "recipe", "dispatch",
              "priority", "estimate", "uncertainty", "exclusive", "exclusive_reason", "window", "manual", "light",
              "depends", "review", "client_pid",
              "estimate_source", "parent", "detached", "interactive", *EXECUTION_FIELDS, *OWNER_FIELDS, *RESOURCES)
ROLES = {"panel": {"mode", "headroom", "blocks", "reminder", "uncertainty", "estimate", "priority", "inventory", "end-manual"},
         "orchestrator": {"mode", "reminder", "uncertainty", "estimate", "priority", "submit", "inventory", "cancel", "review"},
         "agent": {"submit", "progress", "review", "estimate", "cancel"}}
REQUIREMENTS = ("require_dispatch", "require_estimate", "require_priority")
PROCESS_LISTS = ("human_processes", "measurement_conflicts")


def permit(actor, action):
    check(actor["role"] == "owner" or action in ROLES.get(actor["role"], ()), "Permission denied", FORBIDDEN)


def can_end_manual(job):
    return job["state"] == "running" and job.get("manual") is True


def can_read(actor, job):
    return actor["role"] == "owner" or (job["project_id"] in actor["projects"] and
            (actor["role"] == "orchestrator" or actor["id"] == job["actor"]))


def priority(actor, value):
    limit = PRIORITY_LIMIT if actor["role"] == "agent" else OPERATOR_LIMIT
    return integer(value, actor.get("min_priority", -limit), actor.get("max_priority", limit))


def labels(value):
    fields(value, ("en", "pl"))
    text(value.get("en"))
    return {key: text(label) for key, label in value.items()}


def _light_type(rule, mode):
    check(not rule.get("light") or (mode == "shared" and not rule.get("preempts") and not rule.get("offscreen")),
          "A light type must be shared, without preemption or an off-screen slot")


def _type(rule):
    fields(rule, ("access", "labels", "overrides", "attempts", "human_prompt", *RESOURCES, *FLAGS))
    mode = rule.get("access", "shared")
    check(mode in ("shared", "exclusive", "window"), "Unknown access")
    check(not rule.get("measurement") or (mode == "exclusive" and not rule.get("restartable")),
          "A measurement must be exclusive and cannot be preempted")
    check(mode != "window" or rule.get("human_prompt"), "A window needs a prompt")
    _light_type(rule, mode)
    for key in ("labels", "human_prompt"):
        if key in rule:
            labels(rule[key])
    for key in FLAGS:
        check(type(rule.get(key, False)) is bool, "Expected boolean policy")
    for key in RESOURCES:
        integer(rule.get(key, 0), int(key == "cores" and key in rule))
    overrides = rule.get("overrides", [])
    check(isinstance(overrides, list) and all(k in RESOURCES for k in overrides), "Unknown resource override")
    integer(rule.get("attempts", 1), 1, MAX_ATTEMPTS)


def _named(items, required=True):
    check(isinstance(items, dict) and (items or not required), "Expected named policy entries")
    for key, value in items.items():
        text(key)
        check(isinstance(value, dict), "Expected policy object")
        yield key, value


def _project(project):
    fields(project, ("version", "types", "recipes", *REQUIREMENTS))
    integer(project.get("version"), 1)
    for key in REQUIREMENTS:
        check(type(project.get(key, False)) is bool, "Expected boolean requirement")
    for _, rule in _named(project.get("types")):
        _type(rule)
    for _, recipe in _named(project.get("recipes", {}), required=False):
        fields(recipe, ("type", *EXECUTION_FIELDS))
        check(text(recipe.get("type")) in project["types"], "Recipe needs a declared type")
        _payload(recipe)


def _principal(name, actor, projects):
    fields(actor, ("id", "role", "projects", "verifier", "min_priority", "max_priority", "local_exec",
                   "dispatch", "context"))
    check(actor.get("id") == name and actor.get("role") in ("owner", *ROLES), "Invalid principal")
    check(re.fullmatch(r"[a-f0-9]{64}", text(actor.get("verifier"))), "Invalid principal verifier")
    allowed = actor.get("projects")
    check(isinstance(allowed, list) and all(text(p) in projects for p in allowed), "Unknown project")
    check(type(actor.get("local_exec", False)) is bool, "Expected boolean authorization")
    default = PRIORITY_LIMIT if actor["role"] == "agent" else OPERATOR_LIMIT
    lower = integer(actor.get("min_priority", -default), -OPERATOR_LIMIT, OPERATOR_LIMIT)
    integer(actor.get("max_priority", default), lower, OPERATOR_LIMIT)
    context(fields(actor.get("context", {}), OWNER_FIELDS))
    ownership(actor, {}, {})


def validate(config):
    fields(config, ("machine", "port", "capacity", "projects", "principals", "reserve_gb", "offscreen_limit",
                    "keep_logs", "long_exclusive_seconds", *PROCESS_LISTS))
    text(config.get("machine"))
    integer(config.get("reserve_gb", 0), 0, config["capacity"]["mem_gb"])
    integer(config.get("offscreen_limit", 0))
    integer(config.get("keep_logs", 0))
    integer(config.get("long_exclusive_seconds", 1), 1)
    for key in PROCESS_LISTS:
        names = config.get(key, [])
        check(isinstance(names, list) and all(text(n) for n in names), "Expected process names")
    for _, project in _named(config.get("projects")):
        _project(project)
    for key, actor in _named(config.get("principals")):
        _principal(key, actor, config["projects"])


def _payload(body):
    argv = body.get("argv")
    check(isinstance(argv, list) and argv and all(isinstance(s, str) and "\0" not in s for s in argv)
          and argv[0], "Expected command arguments")
    env = body.get("env", {})
    check(isinstance(env, dict) and all(k.isidentifier() and not k.upper().startswith("OMQ_")
          and isinstance(v, str) and "\0" not in v for k, v in env.items()), "Invalid environment")
    cwd = body.get("cwd")
    check(isinstance(cwd, str) and Path(cwd).is_absolute() and "\0" not in cwd, "Expected an absolute working directory")
    return dict(argv=argv, cwd=cwd, env=env)


def payload_for(body, actor, project, recipes_only):
    if "recipe" in body:
        check(not body.keys() & set(EXECUTION_FIELDS), "A recipe owns its execution parameters")
        recipe = project.get("recipes", {}).get(text(body["recipe"]))
        check(recipe and body.get("type", recipe["type"]) == recipe["type"], "Unknown recipe or mismatched type")
        return _payload(recipe), recipe["type"]
    check(not recipes_only and local_execution(actor), "Choose an approved recipe", FORBIDDEN)
    return _payload(body), text(body.get("type", DEFAULT_TYPE))


def context(body):
    return {k: text(body[k], MAX_PATH) for k in OWNER_FIELDS if k in body}


def local_execution(actor):
    return actor["role"] == "owner" or (actor["role"] == "agent" and actor.get("local_exec") is True)


def ownership(actor, project, body):
    owner = context(body)
    for key, fixed_value in actor.get("context", {}).items():
        check(owner.get(key, fixed_value) == fixed_value, "Wrong agent context", FORBIDDEN)
        owner[key] = fixed_value
    fixed = actor.get("dispatch")
    dispatch = body.get("dispatch", fixed)
    check(not fixed or dispatch == fixed, "Wrong dispatch", FORBIDDEN)
    check(dispatch or not project.get("require_dispatch"), "This project requires an Orca dispatch")
    if dispatch is not None:
        check(re.fullmatch(r"ctx_[a-zA-Z0-9_-]+", text(dispatch, MAX_KEY)), "Invalid dispatch")
        owner["dispatchId"] = dispatch
    return owner


def human(review, actor):
    fields(review, ("question", "impact"))
    return dict(question=text(review.get("question")), impact=text(review.get("impact")),
                requester=actor["id"], revision=1, state="pending")


def resources(body, rule, capacity):
    values = {}
    for key in RESOURCES:
        minimum = rule.get(key, int(key == "cores"))
        value = integer(body.get(key, minimum), minimum, capacity[key])
        check(value == minimum or key in rule.get("overrides", RESOURCES), "Resource override refused")
        values[key] = value
    return values


def exclusivity(body, rule, manual):
    """Manual work and exclusive types are configured. Only an explicit request must say why."""
    configured = manual or rule.get("access") in ("exclusive", "window")
    if "exclusive_reason" in body:
        check(body.get("exclusive", True), "exclusive_reason requests exclusive access")
        return dict(exclusive=True, exclusive_reason=exclusive_reason(body["exclusive_reason"]))
    check(configured or not body.get("exclusive"), "Explicit exclusive access needs exclusive_reason. " + REASON_HELP)
    return dict(exclusive=configured)


def access(actor, body, rule):
    for field in ("exclusive", "window", "manual", "light"):
        check(type(body.get(field, False)) is bool, "Expected a boolean access option")
    flags = {key: rule.get(key, False) for key in FLAGS}
    flags["light"] = body.get("light", flags["light"])
    # Keep existing foreground policies restricted. A submitter cannot bypass a pause or personal reserve.
    foreground = rule.get("access") == "window"
    if foreground or flags["preempts"]:
        check(actor["role"] in ("owner", "orchestrator"), "Operator permission required", FORBIDDEN)
    manual = body.get("manual", False)
    if manual:
        flags["restartable"] = False
        if "human_prompt" in rule:
            flags["human_prompt"] = rule["human_prompt"]
    return dict(flags, window=foreground or body.get("window", False), manual=manual, manual_override=manual and foreground,
                attempt_limit=rule.get("attempts", 1), **exclusivity(body, rule, manual))


def _details(job, body, actor):
    interactive = body.get("interactive", False)
    check(type(interactive) is bool, "Interactive must be boolean")
    if interactive:
        check(local_execution(actor) and "parent" not in body, "Interactive console unavailable", FORBIDDEN)
    job["interactive"] = interactive
    if "estimate" in body:
        seconds = integer(body["estimate"], 1)
        job.update(estimate_seconds=seconds, initial_seconds=seconds, estimate_author=actor["id"],
                   estimate_at=job["queued"], estimate_source=text(body.get("estimate_source", "submitted")))
    if "review" in body:
        job["review"] = human(body["review"], actor)
    if "profile" in body:
        job["profile"] = text(body["profile"])
    if "size" in body:
        job["size"] = integer(body["size"], 1)
    deps = body.get("depends", [])
    check(isinstance(deps, list) and len(deps) <= MAX_DEPENDENCIES, "Invalid dependency list")
    job["depends"] = [integer(n, 1) for n in deps]
    check(len(set(deps)) == len(deps), "Duplicate dependency")


def resolve(config, actor, body, now, recipes_only=False):
    permit(actor, "submit")
    fields(body, SUBMISSION)
    check(type(body.get("detached", False)) is bool, "Detached must be boolean")
    agent = recipes_only or actor["role"] != "owner" or "dispatch" in body
    presentation = job_text(body, agent)
    project_id = text(body.get("project", DEFAULT_PROJECT))
    project = config["projects"].get(project_id)
    check(project and (actor["role"] == "owner" or project_id in actor["projects"]), "Project denied", FORBIDDEN)
    check("estimate" in body or not (agent or project.get("require_estimate")), "An estimate in seconds is required")
    check("priority" in body or not project.get("require_priority"), "A priority is required")
    payload, kind = payload_for(body, actor, project, recipes_only)
    rule = project["types"].get(kind)
    check(rule is not None, "Unknown job type")
    job = dict(actor=actor["id"], project_id=project_id, policy_version=project["version"],
               state="waiting", since=now, queued=now, **presentation,
               parent=None, attempt=0, priority=priority(actor, body.get("priority", 0)),
               estimate_seconds=None, initial_seconds=None, worktree=None, branch=None,
               type_labels=rule.get("labels", {"en": kind}), **{"class": kind})
    job.update(ownership(actor, project, body), **resources(body, rule, config["capacity"]), **access(actor, body, rule))
    _details(job, body, actor)
    return job, payload


def fingerprint(body):
    return digest(canonical({k: v for k, v in body.items() if k != "client_pid"}))

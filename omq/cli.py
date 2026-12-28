"""Submit once and observe. A disconnected terminal never owns a grant."""
import argparse
from functools import partial
from http.client import HTTPException
import json
import os
from pathlib import Path
import sqlite3
import sys
import time
import uuid

from . import EXIT_FAILURE, MODES, Fault, check, digest
from .attach import attach
from .client import Watch, call, copy_page, exit_status
from .config import initialize
from .httpd import serve
from .job_text import DESCRIPTION_HELP, NAME_HELP, REASON_HELP
from .light import LIGHT_SECONDS
from .policy import OWNER_FIELDS
from .runner import command, supervise
from .uncertainty import HELP

INTERRUPTED = 130
DOWN = "The queue service is not running on this machine. Waiting jobs start only after `omq serve` runs again."
GETS = {"status": "snapshot", "health": "health", "history": "history", "forecast": "forecast"}
SWITCHES = {"pause": ("paused", True), "resume": ("paused", False),
            "drain": ("draining", True), "accept": ("draining", False)}
COMMON = ("type", "project", "profile", "size", "cores", "mem_gb", "gpu_slots", "exclusive")
SUBMIT = ("recipe", "description", "priority", "estimate", "uncertainty", "dispatch", "estimate_source",
          "interactive", "window", "manual", "light", "exclusive_reason", *OWNER_FIELDS)
IDENTITY = ("name", "project", "dispatch", "local_exec", *OWNER_FIELDS)
SUBCOMMANDS = ("cancel", "priority", "set-estimate", "progress", "answered")
READ_ITEM = ("job", "wait", "logs", "attach")
QUERY = "/v1/snapshot"


def _resources(p, estimate=False):
    for option in ("type", "project"):
        p.add_argument("--" + option)
    p.add_argument("--profile", required=estimate)
    p.add_argument("--size", type=int)
    p.add_argument("--cores", type=int)
    p.add_argument("--mem", type=int, dest="mem_gb", metavar="GB")
    p.add_argument("--gpu", nargs="?", const=1, type=int, dest="gpu_slots")
    p.add_argument("--exclusive", action="store_true", default=None)


def _submission(sub):
    run = sub.add_parser("run", help="Submit a command or approved recipe and follow its output")
    _resources(run)
    run.add_argument("--name", help="Required for agents. " + NAME_HELP)
    run.add_argument("--description", help="Required for agents. " + DESCRIPTION_HELP)
    for option in ("key", "recipe", "dispatch", "review", "impact", "estimate-source", *OWNER_FIELDS):
        run.add_argument("--" + option)
    run.add_argument("--exclusive-reason", metavar="TEXT", help="Request exclusive access. " + REASON_HELP)
    run.add_argument("--light", action="store_true", default=None,
                     help=f"Start at once at the lowest CPU priority without a reservation. For one short step "
                          f"(up to {LIGHT_SECONDS} s). Longer work becomes ordinary work.")
    run.add_argument("--detach", action="store_true", help="Return the ticket immediately")
    run.add_argument("--interactive", action="store_true", default=None, help="Allocate a reconnectable console")
    run.add_argument("--window", action="store_true", default=None, help="Mark a visible application window")
    run.add_argument("--manual", action="store_true", default=None,
                     help="Invite someone to act and reserve the machine for this job")
    run.add_argument("--priority", type=int)
    run.add_argument("--estimate", type=int, metavar="SECONDS",
                     help="Required for agents. Estimate total runtime in whole seconds, excluding queue wait.")
    run.add_argument("--uncertainty", help=HELP.replace("%", "%%"))
    run.add_argument("--env", action="append", default=[], metavar="NAME")
    run.add_argument("--after", action="append", default=[], type=int, metavar="TICKET")
    run.add_argument("argv", nargs=argparse.REMAINDER, help="-- PROGRAM ARG ...")


def _edits(sub):
    commands = {op: sub.add_parser(op) for op in (*SUBCOMMANDS, *READ_ITEM)}
    for op, p in commands.items():
        p.add_argument("ticket", type=int)
        if op in SUBCOMMANDS:
            p.add_argument("--revision", type=int)
    commands["logs"].add_argument("--follow", action="store_true")
    commands["cancel"].add_argument("--reason")
    commands["priority"].add_argument("priority", type=int)
    commands["set-estimate"].add_argument("duration", metavar="SECONDS|clear")
    commands["set-estimate"].add_argument("--source", default="edited")
    commands["set-estimate"].add_argument("--uncertainty", help=HELP.replace("%", "%%") + " Use default to reset.")
    commands["answered"].add_argument("--question-revision", required=True, type=int)
    progress = commands["progress"]
    progress.add_argument("done", type=int)
    progress.add_argument("total", type=int)
    progress.add_argument("--stage")
    progress.add_argument("--generation", type=int)


def _settings(sub):
    commands = {op: sub.add_parser(op) for op in (*SWITCHES, "mode", "headroom", "blocks", "reminder", "uncertainty")}
    for p in commands.values():
        p.add_argument("--revision", type=int)
    commands["mode"].add_argument("mode", choices=MODES, nargs="?")
    commands["reminder"].add_argument("minutes", type=int)
    commands["uncertainty"].add_argument("percent", type=int)
    commands["uncertainty"].add_argument("minimum_seconds", type=int)
    commands["headroom"].add_argument("--cpu", required=True, metavar="PERCENT", type=int)
    commands["headroom"].add_argument("--ram", required=True, metavar="GB", type=int)
    commands["blocks"].add_argument("--exclusive", required=True, metavar="MINUTES", type=int)
    commands["blocks"].add_argument("--shared", required=True, metavar="MINUTES", type=int)


def parser(env):
    p = argparse.ArgumentParser(prog="omq", allow_abbrev=False)
    p.add_argument("--home", type=Path, default=Path(env.get("OMQ_HOME", Path.home() / ".omq")))
    p.add_argument("--client", default=env.get("OMQ_CLIENT"))
    sub = p.add_subparsers(dest="op", required=True)
    for op in (*GETS, "serve", "mcp", "_runner", "_exec"):
        sub.add_parser(op)
    init = sub.add_parser("init", help="Initialize a new private queue")
    init.add_argument("--cores", type=int)
    init.add_argument("--ram", type=int)
    init.add_argument("--gpu-slots", type=int, default=0)
    init.add_argument("--port", type=int, default=0)
    _submission(sub)
    _edits(sub)
    _settings(sub)
    auth = sub.add_parser("authorize", help="Issue a local agent credential for one project")
    auth.add_argument("name")
    auth.add_argument("--project", required=True)
    auth.add_argument("--local-exec", action="store_true", help="Allow local commands as the service account")
    for field in ("dispatch", *OWNER_FIELDS):
        auth.add_argument("--" + field)
    sub.add_parser("revoke").add_argument("name")
    sub.add_parser("events").add_argument("--after", type=int, default=0)
    sub.add_parser("backup").add_argument("name")
    estimate = sub.add_parser("estimate")
    _resources(estimate, True)
    estimate.add_argument("--scale", action="store_true")
    return p


def _options(opts, keys):
    return {key: getattr(opts, key) for key in keys if getattr(opts, key) is not None}


def _execution(opts, env):
    argv = opts.argv[1:] if opts.argv[:1] == ["--"] else opts.argv
    check(bool(argv) != bool(opts.recipe), "Provide either --recipe NAME or -- PROGRAM ARG ...")
    if opts.recipe:
        check(not opts.env, "A recipe owns its environment")
        return {"name": opts.name or opts.recipe}
    check(all(k in env for k in opts.env), "Missing requested environment variable")
    return dict(name=opts.name or Path(argv[0]).name, argv=argv, cwd=os.getcwd(), env={k: env[k] for k in opts.env})


def submit_body(opts, env):
    if opts.client not in (None, "owner") or opts.dispatch or env.get("ORCA_AGENT_SESSION_ID"):
        check(opts.name and opts.description and opts.estimate and opts.estimate > 0,
              "Agents must provide --name, --description and --estimate in seconds. " + DESCRIPTION_HELP)
    body = dict(_options(opts, (*SUBMIT, *COMMON)), key=opts.key or uuid.uuid4().hex,
                depends=opts.after, detached=opts.detach, **_execution(opts, env))
    check(bool(opts.review) == bool(opts.impact), "Use --review and --impact together")
    if opts.review:
        body["review"] = dict(question=opts.review, impact=opts.impact)
    if "OMQ_PROJECT" in env:
        body.setdefault("project", env["OMQ_PROJECT"])
    if "OMQ_PARENT_TICKET" in env:
        body["client_pid"] = os.getpid()
        body["parent"] = dict(ticket=int(env["OMQ_PARENT_TICKET"]), generation=int(env["OMQ_PARENT_GENERATION"]))
    return body


def nesting(env):
    """The key of the parent proof: the digest of the child scope. The scope itself stays in this process."""
    return dict(parent=digest(env["OMQ_PARENT_HANDLE"])) if "OMQ_PARENT_TICKET" in env else {}


def display(value, out):
    print(json.dumps(value, ensure_ascii=False), file=out, flush=True)


def bridge(send, source, out):
    for line in source:
        if line.strip():
            reply = send("/mcp", json.loads(line))
            if reply:
                display(reply, out)
    return 0


def _logs(watch, endpoint, out, op):
    # A one-off `logs` reads what is there. A follower waits for more at the daemon.
    read = watch.send if op == "logs" else watch.read
    offset = 0
    while True:
        page = copy_page(read, endpoint, offset, out.buffer)
        if page["data"]:
            offset = page["offset"]
            watch.moved()
        elif op == "logs" or page["finished"]:
            return
        else:
            watch.idle()


def follow(send, ticket, out, op, pause=time.sleep):
    endpoint = f"/v1/jobs/{ticket}"
    watch = Watch(send, pause)
    if op != "wait":
        _logs(watch, endpoint, out, op)
        if op != "run":
            return 0
    version = 0
    while True:
        row = watch.read(endpoint, version=version)
        if "outcome" in row:
            if op == "wait":
                display(row, out)
            if "light_stopped" in row:
                print("omq: stopped:", row["light_stopped"], file=sys.stderr, flush=True)
            return exit_status(row)
        if row["version"] == version:
            watch.idle()
        else:
            watch.moved()
        version = row["version"]


def _edit(opts, send):
    uri = f"/v1/jobs/{opts.ticket}"
    current = {} if opts.revision and (opts.op != "progress" or opts.generation) else send(uri)
    data = {"revision": opts.revision if opts.revision is not None else current["version"]}
    op = opts.op
    if op == "cancel":
        data.update(_options(opts, ("reason",)))
    elif op == "set-estimate":
        op = "estimate"
        data.update(estimate_seconds=None if opts.duration == "clear" else int(opts.duration), source=opts.source)
        if opts.uncertainty is not None:
            data["uncertainty"] = None if opts.uncertainty == "default" else opts.uncertainty
    elif op == "priority":
        data["priority"] = opts.priority
    elif op == "answered":
        op = "review"
        data.update(question_revision=opts.question_revision, answer="continue")
    else:  # progress
        data.update(_options(opts, ("stage", "done", "total")), generation=opts.generation or current["attempt"])
    return send(uri + "/" + op, data)


def _configure(opts, send):
    if opts.op == "mode" and opts.mode is None:
        return send(QUERY)["status"]
    revision = opts.revision if opts.revision is not None else send(QUERY)["status"]["revision"]
    if opts.op == "reminder":
        return send("/v1/reminder", dict(reminder_minutes=opts.minutes, revision=revision))
    if opts.op == "uncertainty":
        values = dict(percent=opts.percent, minimum_seconds=opts.minimum_seconds)
        return send("/v1/uncertainty", dict(uncertainty_defaults=values, revision=revision))
    if opts.op == "headroom":
        key, value = "headroom", dict(cpu_percent=opts.cpu, ram_gb=opts.ram)
    elif opts.op == "blocks":
        key, value = "blocks", dict(exclusive_minutes=opts.exclusive, shared_minutes=opts.shared)
    elif opts.op == "mode":
        key, value = "mode", opts.mode
    else:
        key, value = SWITCHES[opts.op]
    return send("/v1/" + key, {key: value, "revision": revision})


def _operate(opts, send):
    op = opts.op
    if op in GETS:
        return send("/v1/" + GETS[op])
    if op == "job":
        return send(f"/v1/jobs/{opts.ticket}")
    if op == "events":
        return send("/v1/events?after=" + str(opts.after))
    if op == "authorize":
        return send("/v1/agents", _options(opts, IDENTITY))
    if op in ("backup", "revoke"):
        return send("/v1/" + op, {"name": opts.name})
    if op == "estimate":
        return send("/v1/estimates", dict(_options(opts, COMMON), scale=opts.scale))
    if op in SUBCOMMANDS:
        return _edit(opts, send)
    return _configure(opts, send)


def dispatch(opts, send, out, err, env):
    if opts.op == "run":
        job = send("/v1/jobs", submit_body(opts, env), **nesting(env))
        ticket = job["ticket"]
        if "light_declined" in job:
            print("omq: not light:", job["light_declined"] + ". Queued as ordinary work.", file=err, flush=True)
        if opts.detach:
            print(ticket, file=out)
            return 0
        print("Machine Queue ticket", ticket, file=err, flush=True)
        if opts.interactive:
            return attach(send, ticket, out.buffer, err)
        return follow(send, ticket, out, opts.op)
    if opts.op == "attach":
        return attach(send, opts.ticket, out.buffer, err)
    if opts.op in ("logs", "wait"):
        return follow(send, opts.ticket, out, "follow" if getattr(opts, "follow", False) else opts.op)
    display(_operate(opts, send), out)
    return 0


def _local(opts):
    home = opts.home.expanduser().resolve()
    if opts.op == "init":
        config = initialize(home, opts.cores, opts.ram, opts.gpu_slots, opts.port)
        display(dict(machine=config["machine"], home=str(home), capacity=config["capacity"]), sys.stdout)
    elif opts.op == "serve":
        serve(home)
    elif opts.op == "_runner":
        supervise(json.load(sys.stdin.buffer))
    elif opts.op == "_exec":
        return command(sys.stdin.buffer)
    elif opts.op == "mcp":
        return bridge(partial(call, home, opts.client or "agent"), sys.stdin, sys.stdout)
    else:
        return dispatch(opts, partial(call, home, opts.client or "owner"), sys.stdout, sys.stderr, os.environ)
    return 0


def main(args=None):
    try:
        return _local(parser(os.environ).parse_args(args))
    except KeyboardInterrupt:
        return INTERRUPTED
    except ConnectionRefusedError:
        print("omq:", DOWN, file=sys.stderr)
        return EXIT_FAILURE
    except (Fault, OSError, HTTPException, ValueError, KeyError, sqlite3.Error) as error:
        print("omq:", error, file=sys.stderr)
        return EXIT_FAILURE

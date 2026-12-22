"""Stateless Streamable HTTP tools over the same authenticated machine operations."""
from . import CONFLICT, HISTORY_SIZE, MAX_INT, MAX_NAME, MINUTE, MODES, RESOURCES, Fault, canonical, check, fields, integer, text
from .identities import identify
from .job_text import DESCRIPTION_HELP, MAX_REASON, NAME_HELP, MAX_SENTENCES, REASON_HELP
from .light import LIGHT_SECONDS
from .policy import ROLES
from .uncertainty import HELP, PATTERN

VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
INVALID = -32602
INVALID_REQUEST = -32600
NOT_SUPPORTED = -32601
RPC_VERSION = "2.0"
BINDING = ("machine", "instance")
CHANGE = ("ticket", "revision")
WORK = ("profile", "size", *RESOURCES)
NUMBERS = {"ticket", "priority", "size", "limit", "after", "revision", "generation",
           "done", "total", "question_revision", *RESOURCES}
RUNTIME = dict(type="integer", minimum=1, maximum=MAX_INT, examples=[MINUTE],
               description="Estimate total runtime in positive whole seconds, excluding queue wait. "
                           "Use queue_estimate or queue_history for evidence, then supply your own estimate.")
TYPES = {"mode": {"enum": list(MODES)}, "previous": {"enum": list(MODES)}, "scale": {"type": "boolean"},
         "name": dict(type="string", minLength=1, maxLength=MAX_NAME, description=NAME_HELP,
                      examples=["Check invoice totals"]),
         "description": dict(type="string", minLength=1, description=DESCRIPTION_HELP,
                             examples=["Compare invoice totals with the monthly report. List any mismatches."]),
         "estimate": RUNTIME, "estimate_seconds": RUNTIME, "exclusive": {"type": "boolean"},
         "window": dict(type="boolean", description="The application opens a visible window. This alone sends no invitation."),
         "manual": dict(type="boolean", description="Set only when inviting a person to act. The job runs alone."),
         "exclusive_reason": dict(type="string", minLength=1, maxLength=MAX_REASON,
                                  description="Request exclusive access and say why. " + REASON_HELP),
         "light": dict(type="boolean", description="Short one-process work that must never wait: it starts at once at the "
                       f"lowest CPU priority, reserves nothing and becomes ordinary work after {LIGHT_SECONDS} seconds."),
         "uncertainty": dict(type=["string", "null"], pattern="^" + PATTERN + "$",
                             description=HELP + " Use null to restore the machine default."),
         "depends": {"type": "array", "items": {"type": "integer"}},
         "review": {"type": "object", "properties": {"question": {"type": "string"}, "impact": {"type": "string"}},
                    "required": ["question", "impact"], "additionalProperties": False}}
# One definition produces both the tools/list schema and the server's allowed application fields.
TOOLS = {
    "snapshot": ("Read this machine, available recipes, versioned grants and reservations.", None, (), ()),
    "history": ("Compare completed jobs on this host.", None, (), ("limit", "profile", "project_id", "class")),
    "forecast": ("Read the machine forecast, missing estimates and remaining exclusive time.", None, (), ()),
    "job": ("Inspect an owned job and its attempts.", None, ("ticket",), ()),
    "estimate": ("Get evidence from comparable completed attempts.", None, ("profile",),
                 ("project", "type", "scale", "exclusive", "size", *RESOURCES)),
    "events": ("Read committed events since a cursor.", "inventory", ("after",), ()),
    "submit": ("Submit an approved recipe once. Write a human-readable name and a description of the goal "
               f"and expected result in 1 to {MAX_SENTENCES} sentences. Supply an idempotency key and runtime "
               "in seconds.", "submit", ("recipe", "key", "name", "description", "priority", "estimate"),
               ("project", "depends", "review", "dispatch", "uncertainty", "window", "manual", "light",
                "exclusive_reason", *WORK)),
    "set_mode": ("Change future scheduling on this machine. The default priority mode balances base priority "
                 "and waiting time. Strict uses only the base priority, so lower priorities may wait indefinitely.",
                 "mode", ("revision", "previous", "mode"), ()),
    "set_priority": ("Set a waiting job's base priority. Higher numbers win. The host adds any waiting bonus.",
                     "priority", (*CHANGE, "priority"), ()),
    "set_estimate": ("Revise the estimated total runtime of this attempt in seconds, including elapsed time.", "estimate",
                     (*CHANGE, "estimate_seconds"), ("source", "uncertainty")),
    "progress": ("Report completed units for the current attempt.", "progress",
                 (*CHANGE, "generation", "done", "total"), ("stage",)),
    "cancel": ("Explicitly cancel an owned job and its children.", "cancel", CHANGE, ()),
    "answered": ("Continue only after the person answered in the worker conversation.", "review",
                 (*CHANGE, "question_revision"), ())
}


def _schema(name, spec):
    description, action, required, optional = spec
    if action and action != "inventory":
        required = (*BINDING, *required)
    properties = {k: TYPES.get(k, {"type": "integer" if k in NUMBERS else "string"}) for k in (*required, *optional)}
    shape = dict(type="object", required=list(required), properties=properties, additionalProperties=False)
    return dict(name="queue_" + name, description=description, inputSchema=shape)


def methods(actor):
    role = actor["role"]
    return {"queue_" + name: _schema(name, spec) for name, spec in TOOLS.items()
            if role == "owner" or not spec[1] or spec[1] in ROLES[role]}


def _history(api, actor, args):
    limit = integer(args.pop("limit", HISTORY_SIZE), 1, HISTORY_SIZE)
    filters = {k: text(v) for k, v in args.items()}
    rows = api.read(actor, "/v1/history", {})["history"]
    return {"history": [row for row in rows if all(row.get(k) == v for k, v in filters.items())][:limit]}


def _read(api, actor, name, args):
    if name == "snapshot":
        return api.read(actor, "/v1/snapshot", {})
    if name == "history":
        return _history(api, actor, args)
    if name == "job":
        return api.read(actor, "/v1/jobs/" + str(integer(args["ticket"], 1)), {})
    if name == "estimate":
        return api.write(actor, "/v1/estimates", args)
    if name == "events":
        return api.read(actor, "/v1/events", {"after": str(integer(args["after"]))})
    return api.read(actor, "/v1/forecast", {})


def _execute(api, actor, tool, supplied):
    shape = tool["inputSchema"]
    args = dict(fields(supplied, shape["properties"]))
    missing = [k for k in shape["required"] if k not in args]
    check(not missing, "Missing required arguments. Provide " + ", ".join(missing))
    name = tool["name"].removeprefix("queue_")
    operation = TOOLS[name][1]
    if not operation or name == "events":
        return _read(api, actor, name, args)
    check(args.pop("machine") == api.engine.config["machine"] and args.pop("instance") == api.instance,
          "Machine or instance changed. Read the queue again", CONFLICT)
    if operation == "review":
        args["answer"] = "continue"
    if operation == "estimate":
        integer(args["estimate_seconds"], 1)
    ticket = integer(args.pop("ticket"), 1) if "ticket" in args else None
    return api.engine.mutate(actor, operation, args, ticket, recipes_only=True)


def _tool(api, actor, tool, args):
    try:
        data = _execute(api, actor, tool, args)
        return dict(content=[dict(type="text", text=canonical(data))], structuredContent=data, isError=False)
    except Fault as fault:
        return dict(content=[dict(type="text", text=str(fault))], isError=True)


def malformed(body):
    return body.get("jsonrpc") != RPC_VERSION or not isinstance(body.get("method"), str) or (
        "id" in body and type(body["id"]) not in (int, str))


def _response(body, code, message):
    return dict(jsonrpc=RPC_VERSION, id=body.get("id"), error=dict(code=code, message=message))


def _initialize(params):
    proposed = params.get("protocolVersion")
    version = proposed if proposed in VERSIONS else VERSIONS[0]
    return dict(protocolVersion=version, capabilities={"tools": {}},
                serverInfo=dict(name="machine_queue", version="0.2.0"))


def rpc(api, key, body):
    actor = identify(api.engine, key)
    if malformed(body):
        return _response({}, INVALID_REQUEST, "Invalid JSON-RPC request")
    method, params = body["method"], body.get("params", {})
    if "id" not in body:
        return None
    if not isinstance(params, dict):
        return _response(body, INVALID, "Expected a params object")
    if method == "initialize":
        result = _initialize(params)
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = dict(tools=list(methods(actor).values()))
    elif method == "tools/call":
        name = params.get("name")
        if not isinstance(name, str) or name not in methods(actor):
            return _response(body, INVALID, "Unknown or unauthorized tool")
        result = _tool(api, actor, methods(actor)[name], params.get("arguments", {}))
    else:
        return _response(body, NOT_SUPPORTED, "Method not found")
    return dict(jsonrpc=RPC_VERSION, id=body["id"], result=result)

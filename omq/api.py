"""Versioned loopback API shared by the CLI and the local Orca adapter."""
from base64 import b64encode
from http import HTTPStatus
import re
from urllib.parse import parse_qsl, urlsplit

from . import CONFLICT, FORBIDDEN, MAX_KEY, NOT_FOUND, PRIVATE_FOLDER, TERMINAL, Fault, check, fields, integer, text
from .console import WRITES
from .history import suggest
from .identities import identify, issue, retire, verifier
from .operations import EDITS, SETTINGS
from .policy import can_read
from .proofs import LEASE
from .runner import log_page, log_size
from .transitions import SIGNALS
from .waits import HOLD_SECONDS

ITEM = re.compile(r"/v1/jobs/([1-9]\d*)(?:/([a-z]+))?")
MAX_CURSOR = 9_223_372_036_854_775_807
PANEL_OPERATIONS = ("mode", "headroom", "blocks", "reminder", "uncertainty", "estimate", "priority", "end-manual")
# The job channel: a supervisor proves its lease, never a principal.
CHANNEL = (*SIGNALS, "console")
VIEWS = {"/api/snapshot": None, "/v1/snapshot": None, "/v1/forecast": "forecast",
         "/api/graph": "graph", "/api/problems": "problems"}


def parse(uri):
    try:
        split = urlsplit(uri)
        pairs = parse_qsl(split.query, strict_parsing=True) if split.query else []
    except ValueError as error:
        raise Fault("Invalid request target") from error
    check(not split.scheme and not split.netloc and not split.fragment and len(dict(pairs)) == len(pairs),
          "Unexpected request target")
    return split.path, dict(pairs)


def _number(raw, high=MAX_CURSOR):
    check(raw.isdecimal() and len(raw) <= len(str(high)), "Expected a nonnegative cursor")
    return integer(int(raw), 0, high)


def _offset(query, name):
    fields(query, (name,))
    return _number(query.get(name, "0"))


def _operator(actor):
    check(actor["role"] in ("owner", "panel", "orchestrator"), "Operator access required", FORBIDDEN)


def _scope(state, actor):
    if actor["role"] in ("owner", "panel"):
        return state
    jobs = {k: [row for row in rows if can_read(actor, row)] for k, rows in state["jobs"].items()}
    tickets = {j["ticket"] for rows in jobs.values() for j in rows}
    for data in (state["status"], state["forecast"]):
        data["long_exclusive"] = [batch for batch in data["long_exclusive"] if tickets.issuperset(batch["tickets"])]
    return dict(jobs=jobs, status=state["status"], recipes=state["recipes"], forecast=state["forecast"],
                reviews=[r for r in state["reviews"] if r["ticket"] in tickets])


def _item(engine, actor, match, query):
    store = engine.store
    ticket = int(match[1])
    with store.lock:
        row = store.get(ticket)
        check(can_read(actor, row), "Access denied", FORBIDDEN)
        row["attempts"] = store.attempts(ticket)
    if match[2] == "logs":
        check(not row.get("logs_removed"), "Log retention elapsed", HTTPStatus.GONE)
        offset = _offset(query, "offset")
        data = log_page(engine.home, row, offset)
        return dict(offset=offset + len(data), data=b64encode(data).decode(), finished=row["state"] in TERMINAL)
    fields(query, ())
    check(not match[2], "Unknown job endpoint", NOT_FOUND)
    return row


class Cursor:
    """What a held job read waits for: another version, or log bytes past an offset, or the end of the job."""

    def __init__(self, engine, ticket, logs, position):
        self.engine = engine
        self.ticket = ticket
        self.logs = logs
        self.position = position
        self.row = None

    def ready(self):
        with self.engine.store.lock:
            self.row = self.engine.store.get(self.ticket)
        if not self.logs:
            return self.row["version"] != self.position
        return self.row["state"] in TERMINAL or bool(self.row.get("logs_removed")) or self.size() > self.position

    def size(self):
        return log_size(self.engine.home, self.row)


class Api:
    def __init__(self, engine, instance):
        self.engine = engine
        self.store = engine.store
        self.instance = instance

    def verifier(self, identity, method, uri):
        """The stored verifier that keys this request's proof, or None. Never a credential."""
        if identity != LEASE:
            return verifier(self.engine, identity)
        match = ITEM.fullmatch(uri.partition("?")[0])
        if method != "POST" or not match or match[2] not in CHANNEL:
            return None
        with self.store.lock:
            lease = self.store.lease(int(match[1]))
        return lease and lease["verifier"]

    def request(self, uri, key, body=None, parent=None):
        """Serve a request that proved the stored verifier `key` of a principal or a lease.

        `parent` is the request's proof of a parent's child scope for a nested submission."""
        path, query = parse(uri)
        match = ITEM.fullmatch(path)
        if body is not None:
            check(not query and isinstance(body, dict), "Expected an object and no query")
            if match and match[2] in CHANNEL:
                return self._signal(match, key, body)
        actor = identify(self.engine, key)
        if body is None:
            actor, query = self._hold(actor, key, path, query)
            return self.read(actor, path, query)
        return self.write(actor, path, body, parent)

    def _hold(self, actor, key, path, query):
        """Hold a job or log read that asks to `wait` until it moves past the client's cursor.

        Access is checked before holding, and the principal is identified again after it, so a
        hold neither reveals another job's changes nor outlives a revocation."""
        match = ITEM.fullmatch(path)
        if not match or "wait" not in query:
            return actor, query
        check(match[2] in (None, "logs"), "Unknown job endpoint", NOT_FOUND)
        query = dict(query)
        seconds = _number(query.pop("wait"), HOLD_SECONDS)
        logs = match[2] == "logs"
        cursor = Cursor(self.engine, int(match[1]), logs, _offset(query, "offset" if logs else "version"))
        moved = cursor.ready()
        check(can_read(actor, cursor.row), "Access denied", FORBIDDEN)
        if not moved and self.engine.waits.hold(cursor.ready, seconds, cursor.size if logs else None):
            actor = identify(self.engine, key)
        query.pop("version", None)
        return actor, query

    def _signal(self, match, key, body):
        ticket = int(match[1])
        if match[2] == "console":
            with self.store.lock:
                return self.engine.console.poll(self.store.get(ticket), self.engine.clock(),
                                                self.store.lease(ticket), key, body)
        return dict(action=self.engine.signal(ticket, key, match[2], body))

    def _events(self, actor, query):
        _operator(actor)
        after = _offset(query, "after")
        with self.store.lock:
            check(self.store.first_event() - 1 <= after <= self.store.sequence(), "Refresh the snapshot", CONFLICT)
            return dict(sequence=self.store.sequence(), events=self.store.events(after))

    def _view(self, actor, path):
        if path.startswith("/api/"):
            _operator(actor)
        snapshot = self.engine.snapshot()
        snapshot["status"]["instance"] = self.instance
        projects = self.engine.config["projects"]
        snapshot["recipes"] = {p: {k: v["type"] for k, v in cfg.get("recipes", {}).items()}
                               for p, cfg in projects.items() if actor["role"] == "owner" or p in actor["projects"]}
        if not path.startswith("/api/"):
            snapshot = _scope(snapshot, actor)
        return snapshot[VIEWS[path]] if VIEWS[path] else snapshot

    def read(self, actor, path, query):
        match = ITEM.fullmatch(path)
        if match:
            return _item(self.engine, actor, match, query)
        if path == "/v1/events":
            return self._events(actor, query)
        fields(query, ())
        if path == "/v1/health":
            cfg = self.engine.config
            return dict(machine=cfg["machine"], capacity=cfg["capacity"], instance=self.instance,
                        version=1, sampled_at=self.engine.clock().now)
        if path == "/v1/history":
            with self.store.lock:
                return dict(history=[j for j in self.store.history() if actor["role"] == "panel" or can_read(actor, j)])
        if path in VIEWS:
            return self._view(actor, path)
        raise Fault("Unknown endpoint", NOT_FOUND)

    def _backup(self, actor, body):
        check(actor["role"] == "owner", "Owner required", FORBIDDEN)
        fields(body, ("name",))
        name = text(body.get("name"), MAX_KEY)
        check(re.fullmatch(r"[a-zA-Z0-9_-]+", name), "Invalid backup name")
        folder = self.engine.home / "backups"
        folder.mkdir(exist_ok=True, mode=PRIVATE_FOLDER)
        path = folder / (name + ".sqlite3")
        self.store.backup(path)
        return dict(name=path.name)

    def write(self, actor, path, body, parent=None):
        if path == "/v1/agents":
            return issue(self.engine, actor, body)
        if path == "/v1/revoke":
            return retire(self.engine, actor, body)
        if path == "/v1/jobs":
            return self.engine.mutate(actor, "submit", body, parent=parent)
        if path == "/v1/estimates":
            with self.store.lock:
                return suggest(self.engine.config, actor, body, self.store.history())
        if path == "/v1/backup":
            return self._backup(actor, body)
        return self._change(actor, path, body)

    def _change(self, actor, path, body):
        op = path.rsplit("/", 1)[-1]
        if path == "/api/inventory" or (path == "/v1/" + op and op in (*SETTINGS, "inventory")):
            return self.engine.mutate(actor, op, body)
        match = ITEM.fullmatch(path)
        if match and match[2] in WRITES:
            with self.store.lock:
                return self.engine.console.write(self.store.get(int(match[1])), self.engine.clock(), actor, op, body)
        if match and match[2] in EDITS:
            return self.engine.mutate(actor, op, body, int(match[1]))
        if path == "/api/" + op and op in PANEL_OPERATIONS:
            data = dict(body)
            ticket = integer(data.pop("ticket", None), 1) if op in EDITS else None
            return self.engine.mutate(actor, op, data, ticket)
        raise Fault("Unknown endpoint", NOT_FOUND)

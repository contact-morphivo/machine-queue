"""Volatile console input, scoped to one authenticated writer and one live attempt."""
from base64 import b64decode, b64encode
from dataclasses import dataclass, field
import secrets

from . import CONFLICT, FORBIDDEN, LOG_PAGE, TIMEOUT, TOKEN_BYTES, Fault, check, digest, fields, integer, text, valid_secret
from .leases import expired, verify
from .policy import local_execution

SESSION_SECONDS = 2 * TIMEOUT
INPUT_LIMIT = LOG_PAGE
MAX_DIMENSION = 4096
WRITES = ("attach", "input", "detach")


def decode(value):
    check(isinstance(value, str), "Expected base64 input")
    try:
        return b64decode(value, validate=True)
    except ValueError as error:
        raise Fault("Invalid input frame") from error


def _check(job, body):
    check(job.get("interactive") and job["state"] == "running" and
          job["attempt"] == integer(body.get("generation"), 1), "No matching interactive attempt", CONFLICT)


@dataclass
class Session:
    principal: str
    verifier: str
    generation: int
    expires: float
    serial: int = 0
    data: bytearray = field(default_factory=bytearray)
    size: dict = field(default_factory=dict)

    def push(self, body, now):
        fields(body, ("key", "serial", "generation", "data", "rows", "cols"))
        serial = integer(body.get("serial"), 1)
        check(serial == self.serial + 1, "Stale console frame", CONFLICT)
        data = decode(body.get("data", ""))
        check(len(data) + len(self.data) <= INPUT_LIMIT, "Input buffer full", CONFLICT)
        if "rows" in body or "cols" in body:
            self.size = {key: integer(body.get(key), 1, MAX_DIMENSION) for key in ("rows", "cols")}
        self.data.extend(data)
        self.serial = serial
        self.expires = now.mono + SESSION_SECONDS

    def drain(self):
        frame = self.size
        self.size = {}
        if self.data:
            frame["data"] = b64encode(self.data).decode()
            self.data.clear()
        return frame


class Console:
    def __init__(self):
        self.live = {}

    def _session(self, job, now):
        current = self.live.get(job["ticket"])
        if current and current.expires > now.mono and current.generation == job["attempt"]:
            return current

    def prune(self, rows, now):
        self.live = {j["ticket"]: self.live[j["ticket"]] for j in rows
                     if j["state"] == "running" and self._session(j, now)}

    def write(self, job, now, actor, op, body):
        check(local_execution(actor) and (actor["id"] == job["actor"] or actor["role"] == "owner"),
              "Not the terminal owner", FORBIDDEN)
        _check(job, body)
        ticket = job["ticket"]
        session = self._session(job, now)
        if op == "attach":
            fields(body, ("generation",))
            check(not session, "Another observer holds the keyboard", CONFLICT)
            key = secrets.token_urlsafe(TOKEN_BYTES)
            self.live[ticket] = Session(actor["id"], digest(key), job["attempt"], now.mono + SESSION_SECONDS)
            return dict(key=key)
        check(session and session.principal == actor["id"] and valid_secret(text(body.get("key")), session.verifier),
              "Attachment expired", CONFLICT)
        if op == "detach":
            del self.live[ticket]
        else:
            session.push(body, now)
        return {}

    def poll(self, job, now, lease, token, body):
        fields(body, ("generation",))
        _check(job, body)
        verify(lease, token, job["attempt"])
        check(not expired(lease, now), "Expired grant", CONFLICT)
        session = self._session(job, now)
        return session.drain() if session else {}

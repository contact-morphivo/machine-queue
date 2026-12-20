"""Host-issued agent identities. A worker name on its own is never authorization."""
import re
import secrets

from . import CONFLICT, FORBIDDEN, MAX_NAME, TOKEN_BYTES, check, digest, fields, text
from .config import authenticate, private_write
from .policy import OWNER_FIELDS, context, ownership
from .proofs import LEASE


def verifier(engine, name):
    """The stored verifier of a configured or issued principal, None when unknown or revoked."""
    for principal in engine.config["principals"].values():
        if principal["id"] == name:
            return principal["verifier"]
    with engine.store.lock:
        return engine.store.verifier(name)


def identify(engine, key):
    """The principal whose stored verifier the request proved. Revocation takes effect at once."""
    with engine.store.lock:
        identity = engine.store.principal(key)
    return identity or authenticate(engine.config, key)


def _name(actor, body, allowed=()):
    check(actor["role"] == "owner", "Owner required", FORBIDDEN)
    fields(body, ("name", *allowed))
    name = text(body.get("name"), MAX_NAME)
    check(re.fullmatch(r"[a-z][a-z0-9_]*", name), "Use a lowercase identifier")
    return name


def issue(engine, actor, body):
    name = _name(actor, body, ("project", "dispatch", "local_exec", *OWNER_FIELDS))
    check(name != LEASE, "Name reserved for the job channel", CONFLICT)
    config = engine.config
    project = text(body.get("project"))
    check(project in config["projects"], "Unknown project")
    ownership({}, config["projects"][project], body)
    local = body.get("local_exec", False)
    check(type(local) is bool, "Expected boolean execution permission")
    claim = dict(id=name, projects=[project], role="agent", context=context(body), local_exec=local)
    if "dispatch" in body:
        claim["dispatch"] = body["dispatch"]
    token = secrets.token_urlsafe(TOKEN_BYTES)
    file = engine.home / (name + ".json")
    with engine.store.tx():
        check(name not in config["principals"] and not file.exists(), "Name already in use", CONFLICT)
        engine.store.register(claim, digest(token), actor["id"], engine.clock().now)
        private_write(file, dict(machine=config["machine"], token=token))
    return claim


def retire(engine, actor, body):
    name = _name(actor, body)
    with engine.store.tx():
        engine.store.revoke(name, actor["id"], engine.clock().now)
    (engine.home / (name + ".json")).unlink(missing_ok=True)
    return dict(revoked=name)

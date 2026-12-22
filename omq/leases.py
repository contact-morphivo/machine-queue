"""Generation-scoped supervisor and child capabilities. Only verifiers enter SQLite."""
import hmac
import secrets
from . import (CONFLICT, FORBIDDEN, LEASE_SECONDS, TOKEN_BYTES, canonical, check, digest,
               integer)
from .admission import cost, fits
from .light import unreserved
from .processes import lineage


def scope(token):
    return digest("child:" + token)


def _extend(lease, clock, serial):
    lease.update(serial=serial, renewed=clock.now, expires=clock.now + LEASE_SECONDS,
                 deadline=clock.mono + LEASE_SECONDS)


def grant(job, clock):
    token = secrets.token_urlsafe(TOKEN_BYTES)
    generation = job["attempt"] + 1
    lease = dict(generation=generation, verifier=digest(token), nested=digest(scope(token)),
                 completion=digest("result:" + token), boot=clock.boot)
    _extend(lease, clock, 0)
    job.update(attempt=generation, state="granted", since=clock.now, pid=0, born=None)
    return token, lease


def expired(lease, clock):
    return lease["boot"] != clock.boot or clock.mono >= lease["deadline"]


def verify(lease, key, generation):
    """The request proved this generation's lease verifier `key`."""
    check(lease and lease["generation"] == generation and hmac.compare_digest(key, lease["verifier"]),
          "Invalid or retired lease", FORBIDDEN)


def pulse(lease, clock, serial):
    check(not expired(lease, clock) and integer(serial, 1) > lease["serial"], "Expired or replayed heartbeat", CONFLICT)
    _extend(lease, clock, serial)


def nested(job, parent, lease, link, caller, clock, proof, related=lineage):
    """`proof` must prove the child scope's stored digest for this ticket and grant. The scope never travels."""
    check(lease and not expired(lease, clock) and parent["state"] == "running", "Inactive parent", CONFLICT)
    check(link.get("generation") == lease["generation"] and proof is not None and
          proof.proves(lease["nested"], parent["ticket"], lease["generation"]), "Invalid parent grant", FORBIDDEN)
    check(related(integer(caller, 1), parent["pid"], parent["born"]), "Not a descendant", FORBIDDEN)
    check(job["project_id"] == parent["project_id"] and job["actor"] == parent["actor"], "Wrong owner", FORBIDDEN)
    check(not job["depends"] and "review" not in job and not job["exclusive"],
          "A dependent or exclusive child could deadlock its parent")
    check(not unreserved(parent), "Light work cannot start queued children. Submit the parent as ordinary work")
    check(fits(cost(job), cost(parent)), "Child request exceeds the root reservation", CONFLICT)
    job["parent"] = parent["ticket"]


def _signature(key, result):
    return hmac.digest(key.encode(), canonical(result).encode(), "sha256").hex()


def receipt(token, generation, code, ended_at=None, reason=None):
    result = dict(generation=generation, exit_code=code, ended_at=ended_at, reason=reason)
    return dict(result, proof=_signature(digest("result:" + token), result))


def confirm(lease, data):
    proof = data.get("proof")
    if not isinstance(proof, str) or not proof.isascii() or type(data.get("exit_code")) is not int:
        return False
    result = {k: v for k, v in data.items() if k != "proof"}
    return result.get("generation") == lease["generation"] and hmac.compare_digest(
        _signature(lease["completion"], result), proof)


def action(job):
    return "run" if job["state"] == "running" else "stop"

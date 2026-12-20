"""Loopback challenge and response. Neither side sends a credential or its verifier.

While the daemon is down another account may listen on its port. Each request therefore answers a
single-use challenge with an HMAC keyed by the credential's verifier, and a client keeps a reply only
when it proves the same verifier back. A listener without the verifier learns nothing it can reuse.
"""
from collections import OrderedDict
import hashlib
import hmac
import re
import secrets
import threading
import time

from . import FORBIDDEN, MINUTE, Fault, check

LABEL = "omq proof v1"
HEADER = "X-OMQ-Proof"
# A nested submission's proof of its parent's child scope. The scope itself never leaves the child.
PARENT_HEADER = "X-OMQ-Parent"
CHALLENGE_PATH = "/v1/challenge"
CHALLENGE_SECONDS = MINUTE // 2
# Open at once. Loopback clients cannot keep more requests in flight than this.
CHALLENGE_LIMIT = 512
NONCE_BYTES = 16
# A challenge reply is one short JSON object. Anything larger is not the daemon.
CHALLENGE_REPLY_BYTES = 96
# The job-channel identity. Its key is the verifier of the ticket's live lease.
LEASE = "lease"
NONCE = re.compile(r"[A-Za-z0-9_-]{22}")
AUTHORIZATION = re.compile(r"OMQ-Proof id=([A-Za-z0-9_-]{1,64}), challenge=([A-Za-z0-9_-]{22}), "
                           r"nonce=([A-Za-z0-9_-]{22}), proof=([0-9a-f]{64})")
DIGEST = re.compile(r"[0-9a-f]{64}")
UNPROVEN = "The service on the queue port did not prove it is the machine queue"


def _mac(verifier, *parts):
    return hmac.new(verifier.encode(), "\n".join((LABEL, *parts)).encode(), hashlib.sha256).hexdigest()


def client_proof(verifier, identity, challenge, nonce, method, target):
    return _mac(verifier, "client", identity, challenge, nonce, method, target)


def server_proof(verifier, identity, challenge, nonce):
    return _mac(verifier, "server", identity, challenge, nonce)


def parent_proof(key, identity, challenge, nonce, method, target, ticket, generation):
    """Keyed by the stored `nested` digest of the child scope, bound to one exchange, ticket and grant."""
    return _mac(key, "parent", identity, challenge, nonce, method, target, str(ticket), str(generation))


class Parent:
    """The parent proof a request carried, checked once the daemon has read the parent's lease."""

    def __init__(self, proof, identity, challenge, nonce, method, target):
        check(DIGEST.fullmatch(proof), "Invalid parent grant", FORBIDDEN)
        self.proof = proof
        self.exchange = (identity, challenge, nonce, method, target)

    def proves(self, key, ticket, generation):
        return same(self.proof, parent_proof(key, *self.exchange, ticket, generation))


def nonce():
    return secrets.token_urlsafe(NONCE_BYTES)


def authorization(verifier, identity, challenge, own, method, target):
    proof = client_proof(verifier, identity, challenge, own, method, target)
    return f"OMQ-Proof id={identity}, challenge={challenge}, nonce={own}, proof={proof}"


def parse(value):
    """(identity, challenge, nonce, proof) from one Authorization value, else 403."""
    match = AUTHORIZATION.fullmatch(value or "")
    check(match, "Credentials required", FORBIDDEN)
    return match.groups()


def same(actual, expected):
    return hmac.compare_digest((actual or "").encode(), expected.encode())


def offered(value):
    """A challenge from the listener, or a refusal to trust it."""
    challenge = value.get("challenge") if isinstance(value, dict) else None
    if not isinstance(challenge, str) or not NONCE.fullmatch(challenge):
        raise Fault(UNPROVEN, FORBIDDEN)
    return challenge


class Challenges:
    """Single use and short-lived, so a proof seen by anyone else is worthless."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.lock = threading.Lock()
        self.open = OrderedDict()

    def issue(self):
        value = nonce()
        with self.lock:
            now = self.clock()
            while self.open and (len(self.open) >= CHALLENGE_LIMIT or next(iter(self.open.values())) < now):
                self.open.popitem(last=False)
            self.open[value] = now + CHALLENGE_SECONDS
        return value

    def take(self, value):
        with self.lock:
            expiry = self.open.pop(value, None)
        return expiry is not None and expiry >= self.clock()

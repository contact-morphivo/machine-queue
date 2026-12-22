"""A local, non-redirecting client. Never publish credentials in command lines."""
from base64 import b64decode
from http.client import HTTPConnection
from http import HTTPStatus
import json
import random
import time
from urllib.parse import urlencode

from . import (CONFLICT, EXIT_FAILURE, FORBIDDEN, LOOPBACK, POLL_SECONDS, TIMEOUT, Fault, canonical, check, digest,
               proofs)
from .config import connect_info, read
from .waits import HOLD_SECONDS

SIGNAL_EXIT = 128
# The longest pause between reads of a daemon that answers at once instead of holding.
MAX_PAUSE = TIMEOUT / 2


def exit_status(job):
    code = job["exit_code"]
    if job["outcome"] == "succeeded":
        return 0
    if job["outcome"] != "failed" or not code:
        return EXIT_FAILURE
    return SIGNAL_EXIT - code if code < 0 else code


def copy_page(send, endpoint, offset, output):
    page = send(endpoint + "/logs?offset=" + str(offset))
    if page["data"]:
        output.write(b64decode(page["data"]))
        output.flush()
    return page


def _challenge(port):
    connection = HTTPConnection(LOOPBACK, port, timeout=TIMEOUT)
    try:
        connection.request("GET", proofs.CHALLENGE_PATH)
        response = connection.getresponse()
        data = response.read(proofs.CHALLENGE_REPLY_BYTES + 1)
        reply = json.loads(data) if response.status == HTTPStatus.OK and len(data) <= proofs.CHALLENGE_REPLY_BYTES else None
    except ValueError:
        reply = None
    finally:
        connection.close()
    return proofs.offered(reply)


def request(info, path, body=None, parent=None, hold=0):
    """One exchange in which neither side reveals the credential or its verifier.

    `parent` is the stored digest of a parent's child scope. It keys a proof of the nested
    submission's `parent` ticket and generation, bound to the same challenge and request.
    `hold` is how long the daemon may keep a read that asked to wait."""
    challenge = _challenge(info["port"])
    nonce = proofs.nonce()
    data = canonical(body).encode() if body is not None else None
    method = "POST" if data else "GET"
    connection = HTTPConnection(LOOPBACK, info["port"], timeout=TIMEOUT + hold)
    headers = {"Authorization": proofs.authorization(info["verifier"], info["id"], challenge, nonce, method, path),
               "X-OMQ-Machine": info["machine"], "X-OMQ-Instance": info["instance"],
               "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    if parent:
        link = body["parent"]
        headers[proofs.PARENT_HEADER] = proofs.parent_proof(parent, info["id"], challenge, nonce, method, path,
                                                            link["ticket"], link["generation"])
    try:
        connection.request(method, path, body=data, headers=headers)
        response = connection.getresponse()
        expected = proofs.server_proof(info["verifier"], info["id"], challenge, nonce)
        check(proofs.same(response.getheader(proofs.HEADER), expected), proofs.UNPROVEN, FORBIDDEN)
        reply = json.loads(response.read() or b"{}")
        if response.status not in (HTTPStatus.OK, HTTPStatus.NO_CONTENT, HTTPStatus.ACCEPTED):
            raise Fault(reply.get("error", "Machine queue refused the request"), response.status)
        return reply
    except ValueError as error:
        raise Fault("Invalid response from the machine queue") from error
    finally:
        connection.close()


def call(home, client, path, body=None, parent=None, hold=0):
    return request(connect_info(home, client), path, body, parent, hold)


class Watch:
    """Reads one job until it moves. The daemon holds each read; an older daemon is polled with backoff.

    Each hold and each pause is drawn at random, so clients started together never wake in step."""

    def __init__(self, send, pause=time.sleep, clock=time.monotonic, draw=None):
        self.send = send
        self.pause = pause
        self.clock = clock
        self.draw = draw or random.Random()
        self.hold = HOLD_SECONDS
        self.delay = POLL_SECONDS
        self.elapsed = 0

    def read(self, path, **cursor):
        """`path` as is, plus the `cursor` to wait past when the daemon can hold the read."""
        started = self.clock()
        try:
            return self._send(path, cursor)
        finally:
            self.elapsed = self.clock() - started

    def _send(self, path, cursor):
        if self.hold:
            separator = "&" if "?" in path else "?"
            hold = self.draw.randint(self.hold // 2, self.hold)
            try:
                return self.send(path + separator + urlencode(dict(cursor, wait=hold)), hold=hold)
            except Fault as fault:
                # A daemon without held reads refuses the unknown query fields.
                if fault.status != HTTPStatus.BAD_REQUEST:
                    raise
                self.hold = 0
        return self.send(path)

    def moved(self):
        self.delay = POLL_SECONDS

    def idle(self):
        """Pause after a reply that did not move, unless the daemon already held it longer than the pause."""
        if self.elapsed < self.delay:
            self.pause(self.draw.uniform(self.delay / 2, self.delay))
            self.delay = min(2 * self.delay, MAX_PAUSE)


def channel(home, launch, action, **data):
    info = read(home / "runtime.json")
    check(info["machine"] == launch["machine"], "Wrong machine", CONFLICT)
    info.update(id=proofs.LEASE, verifier=digest(launch["token"]))
    path = f"/v1/jobs/{launch['ticket']}/{action}"
    return request(info, path, dict(data, generation=launch["generation"]))


def supervisor(home, launch, action, **data):
    return channel(home, launch, action, **data)["action"]

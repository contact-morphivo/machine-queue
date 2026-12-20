"""A local, non-redirecting client. Never publish credentials in command lines."""
from base64 import b64decode
from http.client import HTTPConnection
from http import HTTPStatus
import json

from . import CONFLICT, EXIT_FAILURE, FORBIDDEN, LOOPBACK, TIMEOUT, Fault, canonical, check, digest, proofs
from .config import connect_info, read

SIGNAL_EXIT = 128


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


def request(info, path, body=None, parent=None):
    """One exchange in which neither side reveals the credential or its verifier.

    `parent` is the stored digest of a parent's child scope. It keys a proof of the nested
    submission's `parent` ticket and generation, bound to the same challenge and request."""
    challenge = _challenge(info["port"])
    nonce = proofs.nonce()
    data = canonical(body).encode() if body is not None else None
    method = "POST" if data else "GET"
    connection = HTTPConnection(LOOPBACK, info["port"], timeout=TIMEOUT)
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


def call(home, client, path, body=None, parent=None):
    return request(connect_info(home, client), path, body, parent)


def channel(home, launch, action, **data):
    info = read(home / "runtime.json")
    check(info["machine"] == launch["machine"], "Wrong machine", CONFLICT)
    info.update(id=proofs.LEASE, verifier=digest(launch["token"]))
    path = f"/v1/jobs/{launch['ticket']}/{action}"
    return request(info, path, dict(data, generation=launch["generation"]))


def supervisor(home, launch, action, **data):
    return channel(home, launch, action, **data)["action"]

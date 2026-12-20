"""A local, non-redirecting client. Never publish credentials in command lines."""
from base64 import b64decode
from http.client import HTTPConnection
from http import HTTPStatus
import json

from . import CONFLICT, EXIT_FAILURE, LOOPBACK, TIMEOUT, Fault, canonical, check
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


def request(info, path, body=None):
    connection = HTTPConnection(LOOPBACK, info["port"], timeout=TIMEOUT)
    headers = {"Authorization": "Bearer " + info["token"], "X-OMQ-Machine": info["machine"],
               "X-OMQ-Instance": info["instance"], "Content-Type": "application/json",
               "Accept": "application/json, text/event-stream"}
    try:
        data = canonical(body).encode() if body is not None else None
        connection.request("POST" if data else "GET", path, body=data, headers=headers)
        response = connection.getresponse()
        reply = json.loads(response.read() or b"{}")
        if response.status not in (HTTPStatus.OK, HTTPStatus.NO_CONTENT, HTTPStatus.ACCEPTED):
            raise Fault(reply.get("error", "Machine queue refused the request"), response.status)
        return reply
    except ValueError as error:
        raise Fault("Invalid response from the machine queue") from error
    finally:
        connection.close()


def call(home, client, path, body=None):
    return request(connect_info(home, client), path, body)


def channel(home, launch, action, **data):
    info = read(home / "runtime.json")
    check(info["machine"] == launch["machine"], "Wrong machine", CONFLICT)
    info["token"] = launch["token"]
    path = f"/v1/jobs/{launch['ticket']}/{action}"
    return request(info, path, dict(data, generation=launch["generation"]))


def supervisor(home, launch, action, **data):
    return channel(home, launch, action, **data)["action"]

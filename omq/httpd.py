"""The only listener. Loopback with exact host, instance and principal checks."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import sys
import threading
import uuid

from . import proofs
from . import (CONFLICT, FORBIDDEN, LOOPBACK, MAX_PORT, POLL_SECONDS, REQUEST_LIMIT, TIMEOUT,
               Fault, canonical, check, integer)
from .alerts import Alerts
from .api import Api
from .config import guard, load, private_write, read
from .engine import Engine
from .mcp import VERSIONS, rpc
from .orca import Orca
from .store import Store


def _unique(items):
    body = dict(items)
    check(len(body) == len(items), "Duplicate JSON fields")
    return body


def object_body(data):
    try:
        body = json.loads(data.decode("utf-8"), object_pairs_hook=_unique)
        check(isinstance(body, dict), "Expected a JSON object")
        canonical(body)
        return body
    except (ValueError, RecursionError) as error:
        raise Fault("Invalid JSON") from error


def local_request(server, headers):
    for name in ("Host", "Authorization", proofs.PARENT_HEADER, "X-OMQ-Machine", "X-OMQ-Instance", "Content-Length",
                 "Content-Type"):
        check(len(headers.get_all(name, [])) <= 1, "Duplicate headers")
    check(headers.get("Host") == f"{LOOPBACK}:{server.server_port}" and "Origin" not in headers,
          "Local client required", FORBIDDEN)
    check("Transfer-Encoding" not in headers, "Unexpected transfer encoding")


def authenticate_request(server, headers, method, target):
    """The verifier the request proved, the proof for its reply and any parent proof. No credential travels."""
    local_request(server, headers)
    identity, challenge, nonce, proof = proofs.parse(headers.get("Authorization"))
    # Take the challenge first: a wrong proof also spends it.
    fresh = server.challenges.take(challenge)
    verifier = server.api.verifier(identity, method, target)
    check(fresh and verifier and proofs.same(proof, proofs.client_proof(verifier, identity, challenge, nonce,
                                                                        method, target)),
          "Invalid credentials", FORBIDDEN)
    claim = headers.get(proofs.PARENT_HEADER)
    parent = claim and proofs.Parent(claim, identity, challenge, nonce, method, target)
    return verifier, proofs.server_proof(verifier, identity, challenge, nonce), parent


def current(server, headers, route):
    api = server.api
    if route != "/mcp":
        check(api.engine.config["machine"] == headers.get("X-OMQ-Machine") and
              api.instance == headers.get("X-OMQ-Instance"), "Stale machine or instance", CONFLICT)


class Handler(BaseHTTPRequestHandler):
    timeout = TIMEOUT

    def log_message(self, format, *args):
        # BaseHTTPRequestHandler logs raw request lines. Never log query data.
        return None

    def _body(self):
        check(self.headers.get_content_type() == "application/json", "Expected application/json")
        raw = self.headers.get("Content-Length", "")
        check(raw.isdecimal() and len(raw) <= len(str(REQUEST_LIMIT)), "Invalid content length")
        length = integer(int(raw), 1, REQUEST_LIMIT)
        data = self.rfile.read(length)
        check(len(data) == length, "Incomplete body")
        return object_body(data)

    def _dispatch(self, write):
        method = "POST" if write else "GET"
        if not write and self.path == proofs.CHALLENGE_PATH:
            local_request(self.server, self.headers)
            return HTTPStatus.OK, dict(challenge=self.server.challenges.issue())
        key, self.proven, parent = authenticate_request(self.server, self.headers, method, self.path)
        current(self.server, self.headers, self.path)
        body = self._body() if write else None
        if self.path == "/mcp":
            return self._mcp(key, body)
        result = self.server.api.request(self.path, key, body, parent)
        if write and self.path.startswith("/api/"):
            return HTTPStatus.NO_CONTENT, None
        return HTTPStatus.OK, result

    def _mcp(self, key, body):
        check(body is not None, "Use POST for MCP", HTTPStatus.METHOD_NOT_ALLOWED)
        accept = self.headers.get("Accept", "")
        check("application/json" in accept and "text/event-stream" in accept,
              "Accept JSON and event streams", HTTPStatus.NOT_ACCEPTABLE)
        version = self.headers.get("MCP-Protocol-Version", VERSIONS[-1])
        check(version in VERSIONS, "Unsupported MCP version")
        result = rpc(self.server.api, key, body)
        return (HTTPStatus.OK if result else HTTPStatus.ACCEPTED), result

    def _respond(self, write):
        self.proven = None
        try:
            code, result = self._dispatch(write)
        except Fault as fault:
            code, result = fault.status, {"error": str(fault)}
        except Exception as error:
            print("Queue request failed", type(error).__name__, file=sys.stderr)
            code, result = HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Service unavailable"}
        data = canonical(result).encode() if result is not None else b""
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if code == HTTPStatus.METHOD_NOT_ALLOWED:
            self.send_header("Allow", "POST")
        self.send_header("X-OMQ-Instance", self.server.api.instance)
        if self.proven:
            self.send_header(proofs.HEADER, self.proven)
        self.end_headers()
        if data:
            self.wfile.write(data)

    def do_GET(self):
        self._respond(False)

    def do_POST(self):
        self._respond(True)


class Server(ThreadingHTTPServer):
    daemon_threads = False
    # POSIX needs SO_REUSEADDR for a prompt restart while sockets are in TIME_WAIT.
    # On Windows it can let a second listener bind to the same endpoint.
    allow_reuse_address = os.name == "posix"
    # Held reads end together when one change wakes them, and their clients reconnect at once.
    # The default backlog of five resets those connections. The OS may cap this lower.
    request_queue_size = proofs.CHALLENGE_LIMIT

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.challenges = proofs.Challenges()

    def handle_error(self, request, client_address):
        print("Queue connection ended prematurely", file=sys.stderr)


class Scheduler:
    """Decides on its own thread, so accepting a client never waits for a process scan."""

    def __init__(self, engine, alerts, stop):
        self.engine = engine
        self.alerts = alerts
        self.stop = stop
        self.failure = None
        self.ended = threading.Event()
        self.thread = threading.Thread(target=self._work, name="scheduler")

    def _work(self):
        try:
            while not self.ended.wait(POLL_SECONDS):
                self.engine.step()
                self.engine.waits.tick()
                self.alerts.poll()
        except Exception as error:
            # A daemon that cannot decide must not keep answering. The service manager starts it again.
            self.failure = error
            self.stop()

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.ended.set()
        self.thread.join()
        if self.failure:
            raise self.failure


def binding(home, config):
    port = config["port"]
    path = home / "runtime.json"
    if not port and path.exists():
        previous = read(path)
        check(previous["machine"] == config["machine"], "Service identity mismatch", CONFLICT)
        port = integer(previous["port"], 1, MAX_PORT)
    return LOOPBACK, port


def serve(home):
    config = load(home)
    with guard(home), closing(Store(home)) as store:
        api = Api(Engine(home, config, store), uuid.uuid4().hex)
        with ThreadPoolExecutor() as delivery, Server(binding(home, config), Handler) as server:
            server.api = api
            alerts = Alerts(api.engine, delivery.submit, Orca(os.environ))
            runtime = dict(machine=config["machine"], instance=api.instance, port=server.server_port, machines={})
            private_write(home / "runtime.json", runtime)
            api.engine.step()
            print("Machine Queue ready", server.server_port, flush=True)
            try:
                with Scheduler(api.engine, alerts, server.shutdown):
                    server.serve_forever(poll_interval=POLL_SECONDS)
            finally:
                # Closing the listener joins handler threads. Release held reads first.
                api.engine.waits.close()
        store.checkpoint()

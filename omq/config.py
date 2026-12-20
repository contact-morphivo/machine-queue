"""Private machine state and local principal credentials. No automatic startup."""
from contextlib import contextmanager
from hmac import compare_digest
import json
import os
from pathlib import Path
import secrets
import tempfile
import uuid

import psutil

from . import (CONFLICT, DEFAULT_PROJECT, DEFAULT_TYPE, FORBIDDEN, GIB, MAX_PORT,
               MAX_RAM, PRIVATE_FOLDER, TOKEN_BYTES, Fault, check, digest, integer)


def private_write(path, data):
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(data, file, indent=2)
            file.flush()
            os.fsync(file.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def read(path):
    try:
        with path.open(encoding="utf-8") as source:
            data = json.load(source)
    except (OSError, ValueError) as error:
        raise Fault(f"Cannot read {path.name}. Check the queue home and service.") from error
    check(isinstance(data, dict), "Expected an object in " + path.name)
    return data


def dimensions(cores, ram, gpu):
    if cores is None:
        cores = os.cpu_count() or 1
    if ram is None:
        ram = max(1, psutil.virtual_memory().total // GIB)
    return dict(cores=integer(cores, 1), mem_gb=integer(ram, 1, MAX_RAM), gpu_slots=integer(gpu))


def initialize(home, cores, ram, gpu, port):
    capacity = dimensions(cores, ram, gpu)
    config = dict(machine=uuid.uuid4().hex, port=integer(port, 0, MAX_PORT), capacity=capacity,
                  principals={}, projects={DEFAULT_PROJECT: {"version": 1, "types": {
                      DEFAULT_TYPE: {"labels": {"en": "Job", "pl": "Zadanie"}}}}})
    home.mkdir(mode=PRIVATE_FOLDER, parents=True, exist_ok=True)
    check(not any(home.iterdir()), "Choose an empty queue home", CONFLICT)
    # Reserve initialization before generating a credential or replacing any file.
    (home / "policy.json").touch(exist_ok=False)
    home.chmod(PRIVATE_FOLDER)
    for actor in ("owner", "panel", "orchestrator", "agent"):
        token = secrets.token_urlsafe(TOKEN_BYTES)
        config["principals"][actor] = dict(id=actor, role=actor, verifier=digest(token), projects=[DEFAULT_PROJECT])
        private_write(home / f"{actor}.json", dict(machine=config["machine"], role=actor, token=token))
    private_write(home / "orca.json", dict(source="machine-queue-http", hosts="runtime.json",
                                          credential="panel.json", monitorDispatches=True))
    private_write(home / "policy.json", config)
    return config


def load(home):
    config = read(home / "policy.json")
    limits = config["capacity"]
    dimensions(limits["cores"], limits["mem_gb"], limits["gpu_slots"])
    integer(config["port"], 0, MAX_PORT)
    return config


def connect_info(home, client):
    """Runtime binding and the verifier that keys this principal's proofs. The token stays in its file."""
    check(client.isidentifier(), "Invalid principal")
    credentials = read(home / f"{client}.json")
    runtime = read(home / "runtime.json")
    check(runtime["machine"] == credentials["machine"], "Wrong machine", CONFLICT)
    return dict(runtime, id=client, verifier=digest(credentials["token"]))


def authenticate(config, key):
    for principal in config["principals"].values():
        if compare_digest(key, principal["verifier"]):
            return principal
    raise Fault("Invalid credentials", FORBIDDEN)


@contextmanager
def guard(home, windows=os.name == "nt"):
    # The kernel releases this lock even when the daemon exits abnormally.
    with (home / "writer.lock").open("a+b") as lock:
        lock.seek(0)
        try:
            if windows:
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise Fault("This queue already has a writer", CONFLICT) from error
        yield

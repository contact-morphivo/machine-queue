"""Machine Queue. Importing the package never starts a service or opens a DB."""
from hashlib import sha256
from hmac import compare_digest
from http import HTTPStatus
import json

LOOPBACK = "127.0.0.1"
MAX_INT = 999_999_999
MAX_LABEL = 120
MAX_KEY = 255
MAX_NAME = 64
MAX_RAM = 999_999
MAX_PORT = 65_535
GIB = 1_073_741_824
PERCENT = 100
REFERENCE_TOLERANCE = 20
PRIORITY_MODES = ("priority", "strict")
MODES = (*PRIORITY_MODES, "shortest", "throughput")
TERMINAL = ("succeeded", "failed", "cancelled", "unconfirmed")
RESOURCES = ("cores", "mem_gb", "gpu_slots")
DEFAULT_PROJECT = "local"
DEFAULT_TYPE = "job"
REQUEST_LIMIT = 1_048_576
LOG_PAGE = 65_536
PRIVATE_FOLDER = 0o700
PRIVATE_FILE = 0o600
TOKEN_BYTES = 32
LEASE_SECONDS = 12
POLL_SECONDS = 0.1
BEAT_SECONDS = 2
TIMEOUT = 4
HISTORY_SIZE = 50
MINUTE = 60
TEN_MINUTES = 600
REMINDER_MINUTES = TEN_MINUTES // MINUTE
MAX_REMINDER_MINUTES = 1440
EVENT_LIMIT = 1000
EXIT_FAILURE = 125
FORBIDDEN = HTTPStatus.FORBIDDEN
CONFLICT = HTTPStatus.CONFLICT
NOT_FOUND = HTTPStatus.NOT_FOUND


class Fault(Exception):
    """An expected refusal safe to show to the caller."""

    def __init__(self, message, status=HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = status


def check(condition, message, status=HTTPStatus.BAD_REQUEST):
    if not condition:
        raise Fault(message, status)


def integer(value, low=0, high=MAX_INT):
    check(type(value) is int and low <= value <= high, f"Expected an integer in {low}..{high}")
    return value


def text(value, limit=MAX_LABEL):
    check(isinstance(value, str) and value.strip() and "\0" not in value and len(value) <= limit,
          f"Expected nonempty text up to {limit} characters")
    return value


def fields(body, keys):
    check(isinstance(body, dict) and body.keys() <= set(keys), "Invalid object or unknown fields")
    return body


def canonical(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value):
    return sha256(value.encode()).hexdigest()


def valid_secret(value, verifier):
    return compare_digest(digest(value), verifier)

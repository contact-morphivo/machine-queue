"""Held reads. A waiting client sleeps at the daemon until its job moves, instead of polling over HTTP.

A held request has already spent its challenge and proved its principal. It returns the same reply an
immediate read would return at that moment, so holding reveals nothing a client could not poll for.
"""
import threading
import time

# The longest one read is held. Clients allow this plus their usual transport timeout.
HOLD_SECONDS = 25
# Held reads at once. Each keeps one handler thread. A read beyond the bound is answered at once.
HOLD_LIMIT = 200


class Waits:
    """One condition for all held reads. A committed change or a grown log wakes it."""

    def __init__(self, limit=HOLD_LIMIT, clock=time.monotonic):
        self.limit = limit
        self.clock = clock
        self.changed = threading.Condition()
        self.generation = 0
        self.held = 0
        self.probes = {}
        self.published = None
        self.closed = False

    def hold(self, ready, seconds, probe=None):
        """Return when `ready()` holds, `seconds` pass or the service stops. False if not held at all.

        `ready` may take other locks. It always runs outside the condition. `probe` is a cheap
        observation, such as a file size, that the service loop compares on every tick."""
        marker = probe and probe()
        token = object()
        with self.changed:
            if self.closed or self.held >= self.limit:
                return False
            self.held += 1
            if probe:
                self.probes[token] = [probe, marker]
        try:
            self._wait(ready, self.clock() + seconds)
        finally:
            with self.changed:
                self.held -= 1
                self.probes.pop(token, None)
        return True

    def _wait(self, ready, deadline):
        while True:
            with self.changed:
                seen = self.generation
            if ready():
                return
            with self.changed:
                remaining = deadline - self.clock()
                if self.closed or remaining <= 0:
                    return
                # A change between the check and this point bumped the generation: check again.
                if seen == self.generation:
                    self.changed.wait(remaining)

    def _wake(self):
        self.generation += 1
        self.changed.notify_all()

    def publish(self, marker):
        """Wake held reads when the committed event sequence `marker` moved."""
        with self.changed:
            if marker != self.published:
                self.published = marker
                self._wake()

    def tick(self):
        """Wake held reads whose probe changed. The service loop calls this, never a client."""
        with self.changed:
            probes = list(self.probes.values())
        moved = False
        for entry in probes:
            value = entry[0]()
            moved = moved or value != entry[1]
            entry[1] = value
        if moved:
            with self.changed:
                self._wake()

    def close(self):
        """Release every held read and refuse new ones, so shutdown does not wait for a hold."""
        with self.changed:
            self.closed = True
            self._wake()

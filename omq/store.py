"""The machine's only SQLite writer. Every state transition and event commit together."""
from contextlib import contextmanager, closing
import json
import sqlite3
import threading

from . import CONFLICT, EVENT_LIMIT, HISTORY_SIZE, NOT_FOUND, PRIVATE_FILE, REMINDER_MINUTES, canonical, check
from . import blocks, uncertainty
from .history import DAY, activity

SCHEMA = """
CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
CREATE TABLE principals (id TEXT PRIMARY KEY, verifier TEXT UNIQUE, claim TEXT NOT NULL);
CREATE TABLE jobs (ticket INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL,
    request_key TEXT NOT NULL, digest TEXT NOT NULL, payload TEXT, data TEXT NOT NULL,
    terminal INTEGER NOT NULL DEFAULT 0, UNIQUE(actor, request_key));
CREATE INDEX live ON jobs(terminal, ticket);
CREATE TABLE leases (ticket INTEGER PRIMARY KEY REFERENCES jobs, data TEXT NOT NULL);
CREATE TABLE attempts (ticket INTEGER REFERENCES jobs, generation INTEGER NOT NULL,
    data TEXT NOT NULL, PRIMARY KEY(ticket, generation));
CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT, ticket INTEGER REFERENCES jobs,
    stamp INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL);
"""
RETENTION = """
CREATE TABLE host (id INTEGER PRIMARY KEY CHECK(id=1), machine TEXT NOT NULL);
ALTER TABLE jobs ADD COLUMN finished_seq INTEGER;
ALTER TABLE jobs ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;
UPDATE jobs SET finished_seq=ticket WHERE terminal=1;
CREATE INDEX completed ON jobs(terminal, finished_seq DESC);
CREATE INDEX artifacts ON jobs(terminal, removed, finished_seq DESC);
"""
COMPLETIONS = """
ALTER TABLE jobs ADD COLUMN ended_at INTEGER;
CREATE INDEX ended ON jobs(ended_at) WHERE ended_at IS NOT NULL;
"""
MIGRATIONS = (SCHEMA, RETENTION, COMPLETIONS)
SCHEMA_VERSION = len(MIGRATIONS)


def _upgrade(db):
    version = db.execute("PRAGMA user_version").fetchone()[0]
    check(0 <= version <= SCHEMA_VERSION, "Queue database needs a compatible daemon", CONFLICT)
    if version == SCHEMA_VERSION:
        return
    db.executescript("BEGIN IMMEDIATE;\n" + "\n".join(MIGRATIONS[version:]))
    # Older database builds can lack the optional JSON1 SQL extension.
    completed = db.execute("SELECT ticket,data FROM jobs WHERE terminal=1 AND ended_at IS NULL").fetchall()
    db.executemany("UPDATE jobs SET ended_at=? WHERE ticket=?",
                   ((json.loads(data).get("ended_at"), ticket) for ticket, data in completed))
    if not version:
        initial = dict(mode="priority", headroom=dict(cpu_percent=0, ram_gb=0), revision=1,
                       paused=False, draining=False)
        db.execute("INSERT INTO settings VALUES(1,?)", (canonical(initial),))
    db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
    db.commit()


class Store:
    def __init__(self, home):
        self.lock = threading.RLock()
        self.db = sqlite3.connect(home / "queue.sqlite3", isolation_level=None, check_same_thread=False)
        try:
            self.db.execute("PRAGMA foreign_keys=ON")
            self.db.execute("PRAGMA journal_mode=WAL")
            self.db.execute("PRAGMA synchronous=FULL")
            self.db.execute("PRAGMA secure_delete=ON")
            _upgrade(self.db)
        except BaseException:
            self.db.close()
            raise

    @contextmanager
    def tx(self):
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                yield
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise

    def close(self):
        self.db.close()

    def bind(self, machine):
        with self.tx():
            self.db.execute("INSERT OR IGNORE INTO host VALUES(1,?)",(machine,))
            actual = self.db.execute("SELECT machine FROM host WHERE id=1").fetchone()[0]
            check(actual == machine, "Database belongs to another machine", CONFLICT)

    def checkpoint(self):
        with self.lock:
            self.db.execute("PRAGMA wal_checkpoint(PASSIVE)")

    def backup(self, path):
        check(not path.exists(), "Backup already exists", CONFLICT)
        path.touch(mode=PRIVATE_FILE, exist_ok=False)
        with self.lock, closing(sqlite3.connect(path)) as copy:
            self.db.backup(copy)

    def _settings(self):
        return json.loads(self.db.execute("SELECT data FROM settings").fetchone()[0])

    def settings(self):
        values = self._settings()
        values.setdefault("reminder_minutes", REMINDER_MINUTES)
        values.setdefault("uncertainty_defaults", uncertainty.DEFAULTS.copy())
        values.setdefault("blocks", blocks.DEFAULTS.copy())
        values.setdefault("block", None)
        return values

    def principal(self, verifier):
        row = self.db.execute("SELECT claim FROM principals WHERE verifier=?", (verifier,)).fetchone()
        return row and json.loads(row[0])

    def verifier(self, name):
        row = self.db.execute("SELECT verifier FROM principals WHERE id=?", (name,)).fetchone()
        return row and row[0]

    def register(self, claim, verifier, actor, now):
        name = claim["id"]
        check(not self.db.execute("SELECT 1 FROM principals WHERE id=?", (name,)).fetchone(),
              "Agent name already issued", CONFLICT)
        self.db.execute("INSERT INTO principals VALUES(?,?,?)", (name, verifier, canonical(claim)))
        self.event(None, now, actor, "authorized", claim)

    def revoke(self, name, actor, now):
        change = self.db.execute("UPDATE principals SET verifier=NULL WHERE id=? AND verifier IS NOT NULL", (name,))
        check(change.rowcount, "No such active agent", NOT_FOUND)
        self.event(None, now, actor, "revoked", dict(id=name))

    def put_settings(self, data, actor, key, now, previous):
        data["revision"] += 1
        prefix = key.removesuffix("_minutes").removesuffix("_defaults")
        data[prefix + "_author"] = actor
        data[prefix + "_at"] = now
        self.db.execute("UPDATE settings SET data=?", (canonical(data),))
        self.event(None, now, actor, key, dict(old=previous, new=data[key]))

    def put_block(self, block, now):
        """Record the current work block. Daemon state never changes the settings revision."""
        data = self._settings()
        data["block"] = block
        self.db.execute("UPDATE settings SET data=?", (canonical(data),))
        self.event(None, now, "daemon", "block", dict(new=block))

    def event(self, ticket, now, actor, kind, detail):
        self.db.execute("INSERT INTO events(ticket,stamp,actor,kind,detail) VALUES(?,?,?,?,?)",
                        (ticket, now, actor, kind, canonical(detail)))
        self.db.execute("DELETE FROM events WHERE seq<=last_insert_rowid()-?", (EVENT_LIMIT,))

    def sequence(self):
        return self.db.execute("SELECT coalesce(max(seq),0) FROM events").fetchone()[0]

    def first_event(self):
        return self.db.execute("SELECT coalesce(min(seq),0) FROM events").fetchone()[0]

    def events(self, after):
        rows = self.db.execute("SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT ?", (after, EVENT_LIMIT))
        return [dict(seq=n, ticket=t, at=stamp, actor=user, kind=kind, detail=json.loads(data))
                for n, t, stamp, user, kind, data in rows]

    def replay(self, actor, key, fingerprint):
        row = self.db.execute("SELECT digest,data FROM jobs WHERE actor=? AND request_key=?", (actor, key)).fetchone()
        if row:
            check(row[0] == fingerprint, "Key already used for a different request", CONFLICT)
            return json.loads(row[1])

    def insert(self, job, key, fingerprint, payload):
        cursor = self.db.execute("INSERT INTO jobs(actor,request_key,digest,payload,data) VALUES(?,?,?,?,?)",
                                 (job["actor"], key, fingerprint, canonical(payload), "{}"))
        job["ticket"] = cursor.lastrowid
        job["id"] = str(job["ticket"])
        job["version"] = 0
        self.save(job, "submitted", job["queued"], job["actor"])

    def get(self, ticket):
        row = self.db.execute("SELECT data FROM jobs WHERE ticket=?", (ticket,)).fetchone()
        check(row, "Unknown ticket", NOT_FOUND)
        return json.loads(row[0])

    def payload(self, ticket):
        raw = self.db.execute("SELECT payload FROM jobs WHERE ticket=?", (ticket,)).fetchone()[0]
        return raw and json.loads(raw)

    def active(self):
        return [json.loads(row[0]) for row in self.db.execute("SELECT data FROM jobs WHERE terminal=0 ORDER BY ticket")]

    def history(self, limit=HISTORY_SIZE):
        rows = self.db.execute("SELECT data FROM jobs WHERE terminal=1 ORDER BY finished_seq DESC LIMIT ?", (limit,))
        return [json.loads(row[0]) for row in rows]

    def activity(self, now):
        rows = self.db.execute("SELECT data FROM jobs WHERE ended_at>? AND ended_at<=?", (now - DAY, now))
        return activity((json.loads(row[0]) for row in rows), now)

    def retired(self, keep):
        rows = self.db.execute("SELECT data FROM jobs WHERE terminal=1 AND removed=0 "
                               "ORDER BY finished_seq DESC LIMIT ? OFFSET ?", (HISTORY_SIZE, keep))
        return [json.loads(row[0]) for row in rows]

    def pruned(self, job, now):
        job["logs_removed"] = True
        self.save(job, "logs_removed", now)
        self.db.execute("UPDATE jobs SET removed=1 WHERE ticket=?", (job["ticket"],))

    def refresh(self, job):
        self.db.execute("UPDATE jobs SET data=? WHERE ticket=?", (canonical(job), job["ticket"]))

    def save(self, job, kind, now, actor="daemon", **detail):
        job["version"] += 1
        self.refresh(job)
        self.event(job["ticket"], now, actor, kind, detail)

    def finish(self, job, outcome, code, now):
        start = job.get("started_at", now)
        duration = max(0, now - start)
        job.update(uncertainty.record(job, now, self.settings()["uncertainty_defaults"]))
        job.update(state=outcome, outcome=outcome, exit_code=code, ended_at=now,
                   wait_seconds=max(0, start - job["queued"]), runtime_seconds=duration)
        for label in ("initial", "estimate"):
            estimate = job.get(label + "_seconds")
            job[label + "_error_seconds"] = duration - estimate if estimate else None
        self.drop_lease(job["ticket"])
        self.save(job, outcome, now, exit_code=code)
        self.db.execute("UPDATE jobs SET terminal=1,payload=NULL,finished_seq=?,ended_at=? WHERE ticket=?",
                        (self.sequence(), now, job["ticket"]))

    def lease(self, ticket):
        row = self.db.execute("SELECT data FROM leases WHERE ticket=?", (ticket,)).fetchone()
        return row and json.loads(row[0])

    def put_lease(self, ticket, data):
        self.db.execute("INSERT OR REPLACE INTO leases VALUES(?,?)", (ticket, canonical(data)))

    def drop_lease(self, ticket):
        self.db.execute("DELETE FROM leases WHERE ticket=?", (ticket,))

    def attempt(self, ticket, generation, data):
        self.db.execute("INSERT OR REPLACE INTO attempts VALUES(?,?,?)", (ticket, generation, canonical(data)))

    def attempts(self, ticket):
        return [json.loads(row[0]) for row in self.db.execute(
            "SELECT data FROM attempts WHERE ticket=? ORDER BY generation", (ticket,))]

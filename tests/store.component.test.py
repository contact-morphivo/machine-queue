import sqlite3
from unittest import TestCase
from omq.store import Store
from support import host, job


class Recovery(TestCase):
    def test_corrupt_state_never_becomes_an_empty_queue(self):
        home,_ = host(self)
        database = home / "queue.sqlite3"
        database.write_bytes(b"bad-database")
        with self.assertRaises(sqlite3.DatabaseError):
            Store(home)
        self.assertEqual(database.read_bytes(),b"bad-database")

    def test_rollback_an_interrupted_transaction_and_consistent_backup(self):
        home,_ = host(self)
        writer = Store(home)
        with writer.tx():
            writer.insert(job(1),"first","fingerprint",{})
        writer.db.execute("BEGIN IMMEDIATE")
        writer.insert(job(2),"second","other",{})
        writer.close()
        after = Store(home)
        self.addCleanup(after.close)
        self.assertEqual([row["ticket"] for row in after.active()],[1])
        self.assertEqual(after.sequence(),1)
        backup = home/"snapshot.sqlite3"
        after.backup(backup)
        copy = sqlite3.connect(backup)
        self.addCleanup(copy.close)
        self.assertEqual(copy.execute("PRAGMA integrity_check").fetchone()[0],"ok")
        self.assertEqual(copy.execute("SELECT COUNT(*) FROM jobs").fetchone()[0],1)

    def test_bootstrap_schema_upgrade_preserves_existing_ticket_and_machine_binding(self):
        from omq.store import SCHEMA
        home,_ = host(self)
        db = sqlite3.connect(home / "queue.sqlite3")
        db.executescript(SCHEMA)
        db.execute("PRAGMA user_version=1")
        db.execute("INSERT INTO jobs(actor,request_key,digest,data,terminal) VALUES(?,?,?,?,?)",
                   ("user","intent","signature",'{"ticket":1,"outcome":"failed","ended_at":100}',1))
        db.commit()
        db.close()
        upgraded = Store(home)
        self.addCleanup(upgraded.close)
        self.assertEqual(upgraded.history()[0]["outcome"],"failed")
        self.assertEqual(upgraded.activity(120)["failed"],1)
        self.assertEqual(upgraded.db.execute("PRAGMA integrity_check").fetchone()[0],"ok")

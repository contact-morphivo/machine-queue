import json
import sqlite3
from unittest import TestCase

from omq import Fault
from omq.store import Store
from support import host, job


class Storage(TestCase):
    def setUp(self):
        self.home, _ = host(self)
        self.store = Store(self.home)
        self.addCleanup(self.store.close)

    def test_insert_replay_append_rollback_and_private_payload(self):
        store = self.store
        self.assertEqual(store.db.execute("PRAGMA journal_mode").fetchone()[0], "wal")
        self.assertEqual(store.db.execute("PRAGMA foreign_keys").fetchone()[0], 1)
        self.assertIsNone(store.replay("owner", "a", "digest"))
        item = job(1)
        with store.tx():
            store.insert(item, "a", "digest", {"argv": ["private"]})
            self.assertEqual(store.active(), [item])
            self.assertEqual(store.payload(1), {"argv": ["private"]})
            self.assertEqual(store.replay("owner", "a", "digest"), item)
            self.assertEqual(store.sequence(), 1)
        self.assertNotIn("private", json.dumps(store.events(0)))
        self.assertEqual(store.events(1), [])
        with self.assertRaises(Fault):
            store.replay("owner", "a", "other")
        with self.assertRaises(Fault):
            store.get(9)
        with self.assertRaises(RuntimeError), store.tx():
            store.save(dict(item, name="rolled back"), "changed", 101, "operator")
            raise RuntimeError("interrupt transaction")
        self.assertNotIn("name", store.get(1))
        self.assertEqual(store.sequence(), 1)
        with store.tx():
            store.finish(item, "succeeded", 0, 110)
        self.assertEqual(store.history()[0]["exit_code"], 0)
        self.assertIsNone(store.payload(1))
        self.assertEqual(store.active(), [])
        self.assertEqual(store.get(1)["outcome"], "succeeded")

    def test_settings_generations_and_backups(self):
        store = self.store
        self.assertEqual(store.settings()["mode"], "priority")
        self.assertEqual((store.settings()["blocks"], store.settings()["block"]),
                         (dict(exclusive_minutes=15, shared_minutes=20), None))
        state = dict(store.settings(), mode="shortest")
        with store.tx():
            store.put_settings(state, "operator", "mode", 101, "priority")
            store.insert(job(1), "a", "d", {})
            store.put_lease(1, dict(generation=1, secret="hash"))
            store.attempt(1, 1, {"result": "spoiled"})
        self.assertEqual(store.settings(), state)
        with store.tx():
            store.put_block(dict(phase="exclusive", since=101), 102)
        self.assertEqual(store.settings(), dict(state, block=dict(phase="exclusive", since=101)))
        self.assertEqual(store.events(0)[-1]["kind"], "block")
        self.assertEqual(store.lease(1)["generation"], 1)
        self.assertEqual(store.attempts(1), [{"result": "spoiled"}])
        dest = self.home / "backup.sqlite3"
        store.backup(dest)
        with self.assertRaises(Fault):
            store.backup(dest)
        snapshot = sqlite3.connect(dest)
        self.addCleanup(snapshot.close)
        self.assertEqual(snapshot.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 1)
        with store.tx():
            store.drop_lease(1)
        self.assertIsNone(store.lease(1))
        self.assertEqual(store.first_event(), 1)
        self.assertEqual(store.events(0)[0]["actor"], "operator")
        store.checkpoint()

    def test_future_database_refused(self):
        self.store.db.execute("PRAGMA user_version=999")
        with self.assertRaises(Fault):
            Store(self.home)

    def test_identity_is_per_database_and_history_is_in_completion_order(self):
        self.store.bind("first")
        self.store.bind("first")
        with self.assertRaises(Fault):
            self.store.bind("second")
        first, second = job(1),job(2)
        with self.store.tx():
            self.store.insert(first,"a","a",{})
            self.store.insert(second,"b","b",{})
            self.store.finish(second,"succeeded",0,110)
            self.store.finish(first,"succeeded",0,120)
        self.assertEqual([row["ticket"] for row in self.store.history()],[1,2])
        self.assertEqual([row["ticket"] for row in self.store.retired(1)],[2])
        with self.store.tx():
            self.store.pruned(second,125)
        self.assertEqual(self.store.retired(1),[])
        self.assertTrue(self.store.get(2)["logs_removed"])

    def test_presence_refresh_is_not_a_job_edit(self):
        item = job(1)
        with self.store.tx():
            self.store.insert(item,"once","v",{})
            item["owner_seen"] = 110
            self.store.refresh(item)
        self.assertEqual(self.store.get(1)["version"],1)
        self.assertEqual(self.store.sequence(),1)
        state = self.store.settings()
        state["mode"] = "shortest"
        with self.store.tx():
            self.store.put_settings(state,"me","mode",110,"priority")
        self.assertEqual(self.store.settings()["mode_author"],"me")
        self.assertEqual(self.store.settings()["mode_at"],110)

    def test_completion_window_uses_timestamps_independently_of_history_and_log_retention(self):
        from omq.history import DAY
        now = 2 * DAY
        with self.store.tx():
            for n in range(1, 67):
                row = job(n, queued=now-DAY, started_at=now-DAY)
                self.store.insert(row, str(n), str(n), {})
                self.store.finish(row, "succeeded", 0, now-DAY+n-1)
        self.assertEqual(len(self.store.history()), 50)
        self.assertEqual(self.store.activity(now)["succeeded"], 65)
        self.assertEqual(self.store.activity(now-DAY+10)["succeeded"], 11)
        self.assertEqual(self.store.activity(now+DAY)["succeeded"], 0)
        self.assertEqual(self.store.activity(now)["hourly"][0], 65)

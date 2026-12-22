"""Crash windows, reordering and concurrency against a real temporary WAL."""
from concurrent.futures import ThreadPoolExecutor
from unittest import TestCase
from unittest.mock import patch, Mock
import sqlite3

from omq import digest
from omq import CONFLICT, LEASE_SECONDS, Fault
from omq.engine import Engine
from omq.leases import receipt
from omq.store import Store
from support import actor, request, service


class Transactions(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.store = self.engine.store
        self.owner = actor()
        self.now = self.engine.clock()

    def add(self, key="same", **kwargs):
        return self.engine.mutate(self.owner,"submit",request(key,**kwargs))

    def test_concurrent_retries_and_conflicting_updates_are_serializable(self):
        def set_value(value):
            try:
                return self.engine.mutate(self.owner,"priority",dict(revision=1,priority=value),1)["version"]
            except Fault as error:
                return error.status
        with ThreadPoolExecutor(max_workers=8) as clients:
            jobs = list(clients.map(lambda _: self.add(), range(16)))
            replies = list(clients.map(set_value, range(1,9)))
        self.assertEqual({row["ticket"] for row in jobs},{1})
        self.assertEqual(replies.count(2),1)
        self.assertEqual(replies.count(CONFLICT),7)
        self.engine.step()
        self.engine.launch.assert_called_once()
        self.assertEqual(self.store.get(1)["attempt"],1)

    def test_failure_after_writing_grant_rolls_back_events_reservations_and_launch(self):
        self.add()
        with patch.object(self.store,"attempt",side_effect=sqlite3.OperationalError("disk full")):
            with self.assertRaises(sqlite3.OperationalError):
                self.engine.step()
        self.engine.launch.assert_not_called()
        self.assertIsNone(self.store.lease(1))
        self.assertEqual(self.store.sequence(),1)
        self.assertEqual(self.store.get(1)["state"],"waiting")
        self.engine.step()
        self.assertEqual(self.store.get(1)["attempt"],1)

    def test_lost_launch_after_commit_and_before_start_never_runs_twice(self):
        self.add(exclusive_reason="Holds the whole machine.")
        self.add("next")
        self.engine.step()
        intent = self.engine.launch.call_args.args[0]
        self.store.close()
        db = Store(self.engine.home)
        self.addCleanup(db.close)
        new = Engine(self.engine.home,self.engine.config,db,self.engine.clock,Mock(),
                     self.engine.observe,self.engine.members,self.engine.stop)
        new.step()
        new.launch.assert_not_called()
        self.now.advance(LEASE_SECONDS)
        new.step()
        self.assertEqual(db.get(1)["state"],"unconfirmed")
        self.assertEqual(new.launch.call_args.args[0]["ticket"],2)
        with self.assertRaises(Fault):
            new.signal(1,digest(intent["token"]),"start",{"generation":1,"pid":42,"born":1})
        self.assertEqual(new.mutate(self.owner,"submit",request("same",exclusive_reason="Holds the whole machine."))["ticket"],1)
        new.launch.assert_called_once()

    def test_no_backfill_while_cancellation_is_fencing_the_process_tree(self):
        self.add(exclusive_reason="Holds the whole machine.")
        self.add("next")
        self.engine.step()
        task = self.engine.launch.call_args.args[0]
        def signal(op, **args):
            return self.engine.signal(1,digest(task["token"]),op,dict(generation=1,**args))
        signal("start",pid=42,born=1)
        self.engine.mutate(self.owner,"cancel",dict(revision=3),1)
        descendant = Mock(pid=47)
        self.engine.members.return_value=[descendant]
        self.engine.step()
        self.engine.stop.assert_called_once_with([descendant])
        self.assertEqual(self.store.get(2)["state"],"waiting")
        self.engine.members.return_value=[]
        self.engine.step()
        self.assertEqual(self.store.get(2)["state"],"waiting")
        signal("release",receipt=receipt(task["token"],1,-9))
        self.engine.step()
        self.assertEqual(self.store.get(2)["state"],"granted")

    def test_logical_outage_and_missing_owner_do_not_override_execution(self):
        self.add(dispatch="ctx_X", exclusive_reason="Holds the whole machine.", description="Check exclusive access.", estimate=30)
        self.engine.mutate(self.owner,"inventory",{"active":["ctx_X"],"ended":[]})
        self.engine.step()
        task = self.engine.launch.call_args.args[0]
        token = task["token"]
        self.engine.signal(1,digest(token),"start",dict(generation=1,pid=42,born=100))
        self.engine.mutate(self.owner,"inventory",{"active":[],"ended":["ctx_X"]})
        self.assertTrue(self.store.get(1)["orphan"])
        self.assertEqual(self.engine.signal(1,digest(token),"heartbeat",dict(generation=1,serial=1)), "run")
        self.assertIsNotNone(self.store.lease(1))

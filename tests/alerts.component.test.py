from concurrent.futures import Future
from unittest import TestCase
from unittest.mock import Mock

from omq import digest
from omq.alerts import Alerts
from omq.api import Api
from omq.config import read
from omq.orca import Orca
from omq.store import Store
from support import actor, request, service


def immediate(fn, *args):
    fn(*args)
    result = Future()
    result.set_result(None)
    return result


class Reminders(TestCase):
    def test_updating_the_host_or_ticket_margin_changes_the_deadline_while_running(self):
        engine = service(self)
        engine.mutate(actor(), "submit", request(estimate=8))
        engine.step()
        grant = engine.launch.call_args[0][0]
        engine.signal(1, digest(grant["token"]), "start", dict(generation=1, pid=42, born=101))
        send = Mock(return_value="sent")
        clock = engine.clock()
        pump = Alerts(engine, immediate, send)
        clock.advance(38)
        pump.poll()
        send.assert_not_called()
        clock.advance(1)
        pump.poll()
        send.assert_called_once()
        engine.mutate(actor("orchestrator"), "uncertainty",
                      dict(revision=1, uncertainty_defaults=dict(percent=0, minimum_seconds=60)))
        clock.advance(29)
        pump.poll()
        send.assert_called_once()
        self.assertNotIn("timing_alert", engine.snapshot()["jobs"]["running"][0])
        clock.advance(1)
        pump.poll()
        self.assertEqual(send.call_count, 2)
        self.assertEqual(engine.store.get(1)["runtime_notice"]["uncertainty_seconds"], 60)
        engine.mutate(actor(), "estimate", dict(estimate_seconds=8, uncertainty="90s",
                                               revision=engine.store.get(1)["version"]), 1)
        clock.advance(29)
        pump.poll()
        self.assertEqual(send.call_count, 2)
        clock.advance(1)
        pump.poll()
        self.assertEqual(send.call_count, 3)

    def test_only_issued_dispatch_can_route_worker_notifications_to_a_run(self):
        engine = service(self)
        dispatch = "ctx_999999999999"
        for i, binding in enumerate(({}, {"dispatch": dispatch}), 1):
            agent = dict(actor("agent"), id=f"agent{i}", local_exec=True, **binding)
            engine.mutate(agent, "submit", request(key=str(i), dispatch=dispatch, estimate=10,
                                                   description="Test runtime notifications."))
            engine.step()
            task = engine.launch.call_args[0][0]
            engine.signal(i, digest(task["token"]), "start", dict(generation=1, pid=40 + i, born=101))
        cli = Mock(side_effect=[
            Mock(returncode=0, stdout=b'{"ok":true,"result":{"dispatchId":"ctx_999999999999","runId":"run_demo"}}'),
            Mock(returncode=0, stdout=b'{"ok":true,"result":{}}')
        ])
        pump = Alerts(engine, immediate, Orca(dict(OMQ_ORCA_CLI="fake"), cli))
        engine.clock().advance(41)
        pump.poll()
        self.assertEqual(cli.call_count, 2)
        self.assertEqual(engine.store.get(1)["runtime_notice"]["delivery"], "local")
        self.assertEqual(engine.store.get(2)["runtime_notice"]["delivery"], "sent")
        self.assertIn("run:run_demo", cli.call_args.args[0])
        self.assertIn(b"ticket #2", cli.call_args.kwargs["input"])
        self.assertIn("10 s ± 30 s".encode(), cli.call_args.kwargs["input"])

    def test_restart_reestimate_and_interval_change_share_the_original_clock(self):
        engine = service(self)
        api = Api(engine, "server")
        panel = digest(read(engine.home / "panel.json")["token"])
        clock = engine.clock()
        engine.mutate(actor(), "submit", request(dispatch="ctx_test", estimate=10, description="Test reminders."))
        engine.step()
        grant = engine.launch.call_args[0][0]
        engine.signal(1, digest(grant["token"]), "start", dict(generation=1, pid=42, born=101))
        send = Mock(return_value="sent")
        pump = Alerts(engine, immediate, send)
        clock.advance(40)
        pump.poll()
        send.assert_not_called()
        clock.advance(1)
        pump.poll()
        self.assertEqual(send.call_count, 1)
        self.assertEqual(engine.snapshot()["jobs"]["running"][0]["overdue_seconds"], 1)
        engine.store.close()
        engine.store = Store(engine.home)
        self.addCleanup(engine.store.close)
        api = Api(engine, "restart")
        pump = Alerts(engine, immediate, send)
        pump.poll()
        self.assertEqual(send.call_count, 1)

        def estimate(value):
            job = engine.store.get(1)
            api.request("/api/estimate", panel, dict(ticket=1, estimate_seconds=value, revision=job["version"]))

        estimate(10)
        clock.advance(1)
        pump.poll()
        self.assertEqual(send.call_count, 1, "Saving the same estimate must not repeat a sent notice")
        estimate(30)
        clock.advance(18)
        pump.poll()
        self.assertEqual(send.call_count, 1)
        clock.advance(1)
        pump.poll()
        self.assertEqual(send.call_count, 2)
        estimate(None)
        clock.advance(599)
        pump.poll()
        self.assertEqual(send.call_count, 2)
        clock.advance(1)
        pump.poll()
        self.assertEqual(send.call_count, 3)
        api.request("/api/reminder", panel, dict(revision=1, reminder_minutes=2, previous=10))
        clock.advance(120)
        pump.poll()
        self.assertEqual(send.call_count, 4)
        self.assertTrue(all(call[0][1]["ticket"] == 1 for call in send.call_args_list))
        self.assertEqual(engine.snapshot()["jobs"]["running"][0]["timing_alert"], "unestimated")
        self.assertEqual(engine.store.get(1)["state"], "running")

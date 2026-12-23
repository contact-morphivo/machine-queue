from subprocess import TimeoutExpired
from unittest import TestCase
from unittest.mock import patch, Mock
import psutil
from omq.processes import (process, lineage, group, stop, clock, monitor, spawn, executable,
                          supervised, detached, boot_id, background, bounded, NICENESS)
from types import SimpleNamespace
from omq import GIB


class ProcessTest(TestCase):
    def test_only_unique_pages_of_verified_processes_offset_the_declared_allowance(self):
        from omq.processes import committed_ram
        a = Mock(pid=10)
        a.memory_full_info.return_value.uss = 3 * GIB // 2
        b = Mock(pid=12)
        b.memory_full_info.return_value.uss = GIB // 2
        unknown = Mock(pid=14)
        unknown.memory_full_info.side_effect = psutil.AccessDenied()
        replaced = Mock(pid=16)
        replaced.is_running.return_value = False
        members = [a, b, unknown, replaced, b]
        self.assertEqual(committed_ram(members, 4), 2)
        self.assertEqual(committed_ram([a], 1), 1)
        self.assertEqual(committed_ram(None, 4), 0)
        self.assertEqual(committed_ram([replaced], 0), 0)
        replaced.memory_full_info.assert_not_called()

    def test_creation_time_lineage_and_lost_identity(self):
        with patch("omq.processes.psutil.Process") as proc:
            handle = proc.return_value
            handle.create_time.return_value = 5
            handle.pid = 14
            handle.status.return_value = "running"
            self.assertIs(process(14, 5), handle)
            self.assertIsNone(process(14, 6))
            self.assertTrue(lineage(14, 14, 5))
            handle.parents.return_value = []
            self.assertFalse(lineage(14, 21, 5))
            handle.status.return_value = psutil.STATUS_ZOMBIE
            self.assertIsNone(process(14, 5))
            proc.side_effect = psutil.NoSuchProcess(14)
            self.assertIsNone(process(14, 0))
            self.assertFalse(lineage(14, 22, 3))
            self.assertFalse(group(0, 0))
            self.assertFalse(group(14, 3, posix=False))

    def test_group_discovery_and_fencing(self):
        child = Mock(pid=13)
        child.children.return_value = []
        child.status.return_value = "running"
        with patch("omq.processes.process", return_value=child):
            self.assertEqual(group(13, 2, posix=False), [child])
        with patch("omq.processes.process", return_value=None), patch("omq.processes.psutil.Process") as owner, \
                patch("omq.processes.psutil.process_iter", return_value=[child]), \
                patch("omq.processes.os.getsid", return_value=12, create=True):
            owner.return_value.create_time.return_value = 10
            self.assertEqual(group(12, 2, posix=True), [])
            owner.return_value.create_time.return_value = 2
            self.assertEqual(group(12, 2, posix=True), [child])
            owner.side_effect = psutil.NoSuchProcess(12)
            self.assertEqual(group(12, 2, posix=True), [child])
            self.assertEqual(group(15, 2, posix=True), [])
        stop([child])
        child.kill.assert_called_once()
        child.kill.side_effect = psutil.NoSuchProcess(13)
        stop([child])
        self.assertTrue(supervised(3, 5, lambda *args: [child]))
        self.assertIsNone(supervised(3, 5, Mock(side_effect=psutil.AccessDenied(3))))

    def test_independent_worker_and_machine_samples(self):
        boot_id.cache_clear()
        self.addCleanup(boot_id.cache_clear)
        with patch("omq.processes.psutil.boot_time", return_value=1), \
                patch("omq.processes.time.time", return_value=7), patch("omq.processes.time.monotonic", return_value=3):
            self.assertEqual((clock().boot, clock().now, clock().mono), ("1", 7, 3))
        with patch("omq.processes.psutil.virtual_memory") as vm, patch("omq.processes.psutil.cpu_percent", return_value=51), \
                patch("omq.processes.psutil.process_iter") as processes:
            vm.return_value.available = 4 * GIB
            processes.return_value = [Mock(info={"name": "Game", "pid": 42}), Mock(info={"name": None, "pid": 11})]
            cfg = {"human_processes": ["GAME"], "measurement_conflicts": ["game"], "capacity": {"cores": 4}}
            self.assertEqual(monitor(cfg, set())["competing_pids"], [42])
            self.assertTrue(monitor(cfg, set())["human_active"])
            self.assertFalse(monitor(cfg, {42})["human_active"])
            self.assertEqual(monitor({}, set())["free_ram_gb"], 4)
        self.assertIn("omq", executable("serve"))
        self.assertTrue(detached(False)["start_new_session"])
        self.assertTrue(detached(True)["creationflags"])
        with patch("omq.processes.subprocess.Popen") as popen:
            handle = spawn("runner", {})
            self.assertIs(handle, popen.return_value)
            self.assertTrue(handle.stdin.write.called)
            handle.stdin.close.assert_called_once()
            popen.reset_mock()
            handle = spawn("_exec",None)
            handle.stdin.write.assert_not_called()

    def test_light_priority_is_the_lowest_each_platform_offers_and_a_refusal_is_harmless(self):
        current = Mock()
        darwin = SimpleNamespace(PRIO_DARWIN_PROCESS=4, PRIO_DARWIN_BG=0x1000, setpriority=Mock())
        background(False, current, darwin)
        current.return_value.nice.assert_called_once_with(NICENESS)
        darwin.setpriority.assert_called_once_with(4, 0, 0x1000)
        with patch("omq.processes.psutil.IDLE_PRIORITY_CLASS", 64, create=True):
            background(True, current, SimpleNamespace())
        current.return_value.nice.assert_called_with(64)
        current.return_value.nice.side_effect = psutil.AccessDenied()
        darwin.setpriority.side_effect = OSError
        background(False, current, darwin)

    def test_a_bounded_command_answers_through_files_and_ends_its_whole_tree_at_the_limit(self):
        seen = []

        def popen(argv, stdin, stdout, stderr, **options):
            seen.append((argv, stdin.read(), options))
            stdout.write(b"a\0b\0")
            return Mock(pid=5, wait=Mock(return_value=3))
        result = bounded(["cli"], input=b"body", timeout=4, popen=popen, creationflags=0)
        self.assertEqual((result.returncode, result.stdout), (3, b"a\0b\0"))
        self.assertEqual(seen, [(["cli"], b"body", dict(creationflags=0))])
        self.assertEqual(bounded(["cli"], popen=popen).stdout, b"a\0b\0")
        child = Mock(pid=5)
        child.wait.side_effect = [TimeoutExpired("cli", 4), TimeoutExpired("cli", 1)]
        with patch("omq.processes.psutil.Process") as proc:
            descendant = Mock()
            proc.return_value.children.return_value = [descendant]
            with self.assertRaises(TimeoutExpired):
                bounded(["cli"], timeout=4, popen=lambda *a, **k: child)
            proc.return_value.kill.assert_called_once_with()
            descendant.kill.assert_called_once_with()
            proc.return_value.children.assert_called_once_with(recursive=True)
            child.wait.side_effect = [TimeoutExpired("cli", 4), 0]
            proc.side_effect = psutil.NoSuchProcess(5)
            with self.assertRaises(TimeoutExpired):
                bounded(["cli"], timeout=4, popen=lambda *a, **k: child)

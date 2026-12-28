import tempfile
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch
from omq import Fault
from omq.config import initialize, load, private_write, read, connect_info, guard, authenticate, dimensions


class Configuration(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name) / "queue"

    def test_no_overwrite_and_credentials_scoped(self):
        config = initialize(self.home, 2, 4, 1, 0)
        self.assertEqual(config, load(self.home))
        with self.assertRaises(Fault):
            initialize(self.home, 3, 5, 1, 0)
        with self.assertRaises(Fault):
            connect_info(self.home, "owner")
        private_write(self.home / "runtime.json", {"port": 8761, "instance": "1", "machine": config["machine"]})
        for actor in ("owner", "orchestrator", "panel", "agent"):
            runtime = connect_info(self.home, actor)
            self.assertEqual(authenticate(config, runtime["verifier"])["id"], actor)
            self.assertEqual(runtime["id"], actor)
            self.assertNotIn("token", runtime)
        with self.assertRaises(Fault):
            authenticate(config, "invalid")
        with self.assertRaises(Fault):
            connect_info(self.home, "../name")
        self.assertNotIn("token", read(self.home / "orca.json"))
        self.assertNotIn(read(self.home / "owner.json")["token"], str(config))

    def test_config_validation_and_writer_lock(self):
        config = initialize(self.home, 1, 2, 0, 0)
        with guard(self.home):
            with self.assertRaises(Fault), guard(self.home):
                self.fail("another writer entered")
        with guard(self.home):
            self.assertEqual(read(self.home / "policy.json"), config)
        config["capacity"]["cores"] = 0
        private_write(self.home / "policy.json", config)
        with self.assertRaises(Fault):
            load(self.home)
        with self.assertRaises(Fault):
            load(self.home / "missing")
        with patch("omq.config.os.cpu_count", return_value=8), patch("omq.config.psutil.virtual_memory") as memory:
            memory.return_value.total = 12 * 2**30
            self.assertEqual(dimensions(None, None, 2), {"cores": 8, "mem_gb": 12, "gpu_slots": 2})

    def test_windows_uses_exclusive_first_byte_and_releases_on_close(self):
        from unittest.mock import Mock
        crt = Mock()
        self.home.mkdir()
        with patch.dict("sys.modules",msvcrt=crt), guard(self.home,windows=True):
            crt.locking.assert_called_once()
        crt.locking.side_effect = OSError("busy")
        with patch.dict("sys.modules",msvcrt=crt), self.assertRaises(Fault), guard(self.home,windows=True):
            self.fail("double writer")

    def test_posix_locks_the_whole_file_without_waiting(self):
        from unittest.mock import Mock
        posix = Mock(LOCK_EX=2, LOCK_NB=4)
        self.home.mkdir()
        with patch.dict("sys.modules", fcntl=posix), guard(self.home, windows=False):
            self.assertEqual(posix.flock.call_args[0][1], 6)
        posix.flock.side_effect = OSError("busy")
        with patch.dict("sys.modules", fcntl=posix), self.assertRaises(Fault), guard(self.home, windows=False):
            self.fail("double writer")

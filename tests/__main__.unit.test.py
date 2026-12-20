import runpy
from unittest import TestCase
from unittest.mock import patch


class Entrypoint(TestCase):
    def test_inherit_cli_status(self):
        with patch("omq.cli.main", return_value=7), self.assertRaises(SystemExit) as exited:
            runpy.run_module("omq.__main__", run_name="__main__")
        self.assertEqual(exited.exception.code, 7)

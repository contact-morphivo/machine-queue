from io import StringIO
import json
from unittest import TestCase
from unittest.mock import Mock

import psutil
from reaper import VARIABLE, main, marked, reap


def process(pid, env, children=(), cmdline=("cmd",)):
    proc = Mock(pid=pid)
    if isinstance(env, Exception):
        proc.environ.side_effect = env
    else:
        proc.environ.return_value = env
    proc.children.return_value = list(children)
    proc.cmdline.return_value = list(cmdline)
    return proc


class Reaper(TestCase):
    def test_marked_processes_and_their_descendants_are_selected_but_never_the_reaper_or_its_own_tree(self):
        job = process(7, {})
        runner = process(5, {VARIABLE: "run"}, [job])
        others = [process(3, {VARIABLE: "other"}), process(4, psutil.AccessDenied(4)), process(6, psutil.NoSuchProcess(6))]
        own = process(9, {VARIABLE: "run"}, [process(10, {})])
        found = marked("run", lambda: [runner, *others, own], own=9)
        self.assertEqual(sorted(p.pid for p in found), [5, 7])

    def test_survivors_of_the_grace_period_are_killed_and_reported(self):
        quick, slow = process(5, {VARIABLE: "run"}), process(6, {VARIABLE: "run"}, cmdline=("omq", "serve"))
        gone = Mock(pid=7)
        gone.cmdline.side_effect = psutil.NoSuchProcess(7)
        waits = []

        def wait(procs, timeout):
            waits.append((sorted(p.pid for p in procs), timeout))
            return [quick], [slow, gone] if len(waits) == 1 else []
        self.assertEqual(reap("run", lambda: [quick, slow], wait, grace=3), ["omq serve"])
        slow.kill.assert_called_once_with()
        quick.kill.assert_not_called()
        self.assertEqual(waits[0], ([5, 6], 3))

    def test_the_lifeline_waits_for_its_pipe_and_the_immediate_form_does_not(self):
        out, stdin = StringIO(), Mock()
        main(["no-such-marker", "--now"], stdin, out)
        stdin.read.assert_not_called()
        self.assertEqual(json.loads(out.getvalue()), dict(survivors=[]))
        main(["no-such-marker"], stdin, out)
        stdin.read.assert_called_once_with()

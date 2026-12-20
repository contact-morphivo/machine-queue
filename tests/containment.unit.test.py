from unittest import TestCase
from unittest.mock import patch, Mock
from types import SimpleNamespace
from omq import EXIT_FAILURE, Fault, digest
from omq.containment import contain, windows_busy, name


class ProcessContainment(TestCase):
    def setUp(self):
        class WinError(Exception):
            def __init__(self, value):
                self.winerror = value
        self.job = Mock(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE=4,JOB_OBJECT_QUERY=8, JOB_OBJECT_TERMINATE=16)
        self.api = Mock()
        self.error = WinError
        self.limit = {"BasicLimitInformation":{"LimitFlags":2}}
        self.job.QueryInformationJobObject.return_value=self.limit
        fake = patch.dict("sys.modules",win32job=self.job,win32api=self.api,
                          winerror=SimpleNamespace(ERROR_FILE_NOT_FOUND=2),
                          pywintypes=SimpleNamespace(error=WinError),
                          win32con=SimpleNamespace(PROCESS_SET_QUOTA=1,PROCESS_TERMINATE=2))
        fake.start()
        self.addCleanup(fake.stop)

    def test_job_assignment_precedes_launch_and_last_close_terminates_tree(self):
        with contain(221,"secret",True) as group:
            self.job.CreateJobObject.assert_called_once_with(None,name(digest("secret")))
            self.assertNotIn("secret",name(digest("secret")))
            self.assertEqual(self.limit["BasicLimitInformation"]["LimitFlags"],6)
            self.api.OpenProcess.assert_called_once_with(3,False,221)
            self.job.AssignProcessToJobObject.assert_called_once()
            self.api.OpenProcess.return_value.Close.assert_called_once()
            self.job.QueryInformationJobObject.return_value={"ActiveProcesses":3}
            self.assertTrue(group.active())
            group.terminate()
            self.job.TerminateJobObject.assert_called_once_with(self.job.CreateJobObject.return_value,EXIT_FAILURE)
        self.job.CreateJobObject.return_value.Close.assert_called_once()
        with contain(1,"secret",False) as inactive:
            self.assertIsNone(inactive)
        self.assertFalse(windows_busy("unused",False))

    def test_permission_failure_is_fail_closed(self):
        self.job.AssignProcessToJobObject.side_effect=self.error(5)
        with self.assertRaises(Fault), contain(221,"secret",True):
            self.fail("command started before protection")
        self.job.CreateJobObject.return_value.Close.assert_called_once()
        self.job.OpenJobObject.side_effect=self.error(5)
        self.assertTrue(windows_busy("verifier",True))
        self.job.OpenJobObject.side_effect=self.error(2)
        self.assertFalse(windows_busy("verifier",True))
        self.job.OpenJobObject.side_effect=None
        self.job.QueryInformationJobObject.return_value={"ActiveProcesses":2}
        self.assertTrue(windows_busy("verifier",True))
        self.job.TerminateJobObject.assert_called_once()
        self.job.QueryInformationJobObject.return_value={"ActiveProcesses":0}
        self.assertFalse(windows_busy("verifier",True))
        self.job.OpenJobObject.return_value.Close.assert_called()

    def test_denial_creating_the_job_never_yields_an_unprotected_handle(self):
        self.job.CreateJobObject.side_effect = self.error(5)
        with self.assertRaises(Fault),contain(1,"secret",True):
            self.fail("uncontained")

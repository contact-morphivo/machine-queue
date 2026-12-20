"""Protect the complete Windows process tree, including descendants after leader exit."""
from contextlib import contextmanager
import os

from . import EXIT_FAILURE, Fault, digest

WINDOWS = os.name == "nt"


def name(verifier):
    return "Local\\MachineQueue-" + verifier


class WindowsJob:
    def __init__(self, api, handle):
        self.api = api
        self.handle = handle

    def active(self):
        info = self.api.QueryInformationJobObject(self.handle, self.api.JobObjectBasicAccountingInformation)
        return bool(info["ActiveProcesses"])

    def terminate(self):
        self.api.TerminateJobObject(self.handle, EXIT_FAILURE)


def _assign(api, handle, pid):
    import win32api
    import win32con
    limits = api.QueryInformationJobObject(handle, api.JobObjectExtendedLimitInformation)
    limits["BasicLimitInformation"]["LimitFlags"] |= api.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    api.SetInformationJobObject(handle, api.JobObjectExtendedLimitInformation, limits)
    process = win32api.OpenProcess(win32con.PROCESS_SET_QUOTA | win32con.PROCESS_TERMINATE, False, pid)
    try:
        api.AssignProcessToJobObject(handle, process)
    finally:
        process.Close()


@contextmanager
def contain(pid, token, windows=WINDOWS):
    if not windows:
        yield None
        return
    import pywintypes
    import win32job
    handle = None
    try:
        try:
            handle = win32job.CreateJobObject(None, name(digest(token)))
            _assign(win32job, handle, pid)
        except pywintypes.error as error:
            raise Fault("Could not contain the Windows command") from error
        yield WindowsJob(win32job, handle)
    finally:
        if handle is not None:
            handle.Close()


def windows_busy(verifier, windows=WINDOWS):
    """Fence on expiry. Even a failed query must not authorize another grant."""
    if not windows:
        return False
    import pywintypes
    import win32job
    import winerror
    try:
        access = win32job.JOB_OBJECT_QUERY | win32job.JOB_OBJECT_TERMINATE
        handle = win32job.OpenJobObject(access, False, name(verifier))
        try:
            job = WindowsJob(win32job, handle)
            if job.active():
                job.terminate()
                return True
            return False
        finally:
            handle.Close()
    except pywintypes.error as error:
        return error.winerror != winerror.ERROR_FILE_NOT_FOUND

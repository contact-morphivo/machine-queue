"""Optional operator-owned transport. Never accept a command or recipient from a job."""
import json
import re
import subprocess

from . import TIMEOUT


def body(machine, job, elapsed):
    ticket = job["ticket"]
    estimate = job["estimate_seconds"]
    plan = f"{estimate} s" if estimate else "no estimate"
    if job.get("uncertainty_seconds") is not None:
        plan += f" ± {job['uncertainty_seconds']} s"
    return (f"Machine {machine}, ticket #{ticket}, dispatch {job.get('dispatchId', 'unknown')}.\n"
            f"Running for {elapsed} s, {plan}. Attempt {job['attempt']}/{job['attempt_limit']}. "
            f"Retry reason {job.get('retry_reason', 'none')}.\n"
            f"Ask the worker for a new total runtime now. The worker can use omq set-estimate {ticket} SECONDS. "
            "Check the job before deciding whether to cancel it.\n"
            f"Job label (data) {json.dumps(job['label'])}")


class Orca:
    def __init__(self, env, run=subprocess.run):
        self.cli = env.get("OMQ_ORCA_CLI")
        self.default = env.get("OMQ_ORCA_RUN")
        self.run = run

    def _call(self, *args, data=None):
        response = self.run([self.cli, "orchestration", *args, "--json"], input=data,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=TIMEOUT,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        result = json.loads(response.stdout)
        if response.returncode or not isinstance(result, dict) or result.get("ok") is not True:
            raise ValueError
        return result["result"]

    def _run_id(self, job):
        dispatch = job.get("dispatchId")
        if not dispatch:
            return self.default
        if not job.get("trusted_dispatch"):
            return None
        row = self._call("worker-show", "--dispatch", dispatch)
        if not isinstance(row, dict) or row.get("dispatchId") != dispatch:
            raise ValueError
        return row["runId"]

    def __call__(self, machine, job, elapsed, current):
        try:
            run = self.cli and self._run_id(job)
            if not run:
                return "local"
            if not re.fullmatch(r"run_[a-zA-Z0-9_-]+", run) or not current():
                return "retry"
            self._call("send", "--to", "run:" + run, "--type", "escalation", "--priority", "high",
                       "--subject", f"Queue {machine} #{job['ticket']} needs a runtime estimate",
                       "--body-file", "-", data=body(machine, job, elapsed).encode("utf-8"))
            return "sent"
        except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
            return "retry"

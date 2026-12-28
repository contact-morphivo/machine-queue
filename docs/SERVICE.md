# Run a standalone machine queue

The service owns the schedule, starts the command for its authenticated submitter
and records its outcome. An agent can close its terminal after receiving a ticket.
A fresh client can read the output, wait for the exit status or attach to a live
interactive process. The service runs without Orca or a project checkout.

**Use one scheduler for a given machine budget.** The examples below are for an
unused host or an isolated trial with synthetic work. Keep an existing production
provider responsible for its workloads until a coordinated drain and cutover.

## Install from a trusted checkout

With Python 3.9 or later, from the repository root on macOS or Linux, run

```sh
python3 -m venv .service-env
source .service-env/bin/activate
python -m pip install .
omq init --cores 4 --ram 8 --gpu-slots 1
omq serve
```

On Windows, the corresponding PowerShell commands are

```powershell
py -3 -m venv .service-env
.\.service-env\Scripts\python.exe -m pip install .
.\.service-env\Scripts\omq.exe init --cores 4 --ram 8 --gpu-slots 1
.\.service-env\Scripts\omq.exe serve
```

Choose realistic capacities. Without explicit values, `init` uses the detected
logical CPU count and total RAM in whole GiB, with zero GPU slots. A GPU slot is
a scheduling unit. The service does not provision GPUs or impose OS CPU quotas.
Installation pulls pinned dependencies. The Python package also builds with
`python -m pip wheel --no-deps .` for installation from a wheel.

Use the same virtual environment in each client terminal. The default private
home is `~/.omq`. Choose another with `OMQ_HOME` or `omq --home PATH COMMAND`.
Initialization refuses a nonempty home. It generates one `policy.json`, individual
credential files and an `orca.json` source descriptor. The first `serve` asks
the OS for an unused loopback port and writes `runtime.json`. Restarts reuse the
port and generate a new instance ID. Use `init --port N` for a fixed port.
A port conflict or a second writer stops startup. A client never switches hosts.

For ongoing use run `omq serve` as a supervised process under the intended user
account, with an absolute executable and home path, the required PATH and a
restart policy. Keep it independent of the editor. Run `omq health` from a second
terminal. When nothing listens, every command says that the service is not running
and exits with an error. Production installation and OS supervision are explicit operator actions.

## Delegate execution to a worker

A principal identifies the submitter. The daemon starts commands under its own
OS account and records the agent identity, project and optional Orca assignment.
For a trusted local worker, the owner can issue a dedicated credential with

```sh
omq authorize alice --project local --dispatch ctx_demo --local-exec
omq --client alice run --detach --key demo-1 --name "Collect result" \
  --description "Check that the worker can return a result. Print a completion marker." \
  --priority 1 --cores 1 --mem 1 --estimate 10 -- python -c "print('done')"
omq --client alice job 1
omq --client alice logs 1
omq --client alice wait 1
```

The ticket numbers in these examples assume a fresh home. Copy the actual ID
printed by `run --detach`. For real work use the actual dispatch, session and
worktree. Optional binding fields include `--session`, `--worktree`, `--task`,
`--workspace`, `--environment` and `--branch`. Conflicting metadata is refused.
Use `OMQ_CLIENT=alice` to select a principal for a terminal. The default for
ordinary CLI operations is the local owner. `omq mcp` defaults to the agent.

| Credential | Operations |
| --- | --- |
| Owner | Local commands, administration, identity issuance and revocation, project and machine controls. |
| Named agent | Approved recipes, own status, results, log, progress, estimate, review acknowledgment and cancellation. `--local-exec` additionally allows local commands and interactive attachments. |
| Orchestrator | Approved recipes, scheduling mode, reminder interval, priority and estimates, project job management, events and dispatch inventory. |
| Panel | Machine snapshot, mode, headroom, work blocks, reminder interval, priority, estimate, dispatch inventory and ending active manual jobs. No general cancellation, command submission, console input or log API. |

The default `agent` and `orchestrator` credentials can submit only configured
recipes. Give workers separate names. `omq revoke alice` invalidates the named
credential and removes its file. The name stays retired. Previously admitted
work retains its supervisor. Use a separate cancellation to stop it.

**Trust boundary.** Anyone with OS access to the owner's credential files can
act as that owner. Use private filesystem permissions or Windows ACLs and a
dedicated account for a different trust domain. A principal supplies API
authorization and attribution within that boundary. It provides no OS sandbox
or account impersonation. `--local-exec` allows arbitrary commands as the service
user. Grant it only to trusted local clients. Keep tokens out of manifests, logs,
arguments and prompts. Treat the home, WAL, backups and command output as private.

**Proof instead of a token.** No client sends a token or its verifier over the
loopback port: while the daemon is down, another account could listen there and
answer in its place. The database and `policy.json` keep only a verifier, the
SHA-256 hex of each token, and that verifier is also the key of every proof. A
client computes it from its token file. The verifier is a credential in its own
right. It lives in the same owner-only home as the token files, so anyone who can
read it could already read a token and act as that principal. Protect backups of
the database and `policy.json` like the credential files.

## Follow, detach and return

```sh
omq --client alice run --interactive --detach --name "Choose variant" \
  --description "Ask which variant to build. Record the choice." --estimate 60 \
  -- python -c "print('Selected', input('Variant? '))"
omq --client alice attach 2
omq --client alice logs 2 --follow
omq --client alice wait 2
```

- A foreground `run` follows combined stdout and stderr. `--detach` returns after
  durable acceptance, even while the job is waiting. Both use the same runner.
  Ordinary commands have no interactive stdin. Closing a viewer leaves work alive.
- Request `--interactive` at submission. The supervisor owns a POSIX pseudo-terminal
  or a Windows input pipe with redirected output. Windows supports line-oriented
  programs. Programs requiring a native Windows console or a full-screen Windows
  terminal need additional platform support.
- `attach` reads the retained output and relays input. **Ctrl+]** leaves the job
  running. On a POSIX terminal **Ctrl+C** can reach the interactive command. Another
  writer must wait for detachment or session expiry. The submitter and the owner
  are eligible. After daemon restart attach again. Input is volatile and never
  replayed automatically. Verify the prompt before resending. A terminal may echo
  typed text into the retained output. Avoid entering secrets.
- `omq wait ID` prints the terminal record and mirrors the command exit code.
  `omq cancel ID` explicitly stops the ticket and its children. Exit 125 denotes
  queue failure, cancellation or an unconfirmed outcome unless the command itself
  returned 125. Consult `outcome` and `exit_code`.
- Local execution preserves the submitting directory and exact argument vector.
  The child gets essential system settings and explicitly selected `--env NAME`
  values. Use an absolute executable path when environments differ. Recipe commands
  own their own directory and environment. The daemon never evaluates a shell string.
  Every child also gets `MSBUILDDISABLENODEREUSE=1`, which no request can change.
  Idle MSBuild nodes would otherwise keep a finished job running. A later build could
  then run its compiler in a node outside its own job.
- A synchronous nested `omq run` inherits a scoped parent handle, project and
  principal. It never sends the handle: it proves it with `X-OMQ-Parent` (see the
  [HTTP reference](#http-reference)). The daemon checks that proof, the process
  lineage and the live generation. It charges
  the root once, fits concurrent siblings into its allowance and rejects excess
  requests, dependencies, reviews, interactive or detached children and new
  exclusivity. Keep the parent alive while its children run.

## Configure project rules

Edit the generated `policy.json` after draining the host. Preserve the generated
machine ID, capacities and principals. Restart the service to load policy changes.
For an isolated trial the following is an example **value of `projects.local`**.
Set `cwd` and the executable to real, trusted absolute paths on the host.

```json
{
  "version": 2,
  "require_dispatch": true,
  "require_priority": true,
  "require_estimate": true,
  "types": {
    "job": {"access": "shared", "cores": 1, "overrides": ["cores", "mem_gb"]},
    "step": {"light": true},
    "bench": {
      "labels": {"en": "Measurement", "pl": "Pomiar"},
      "access": "exclusive", "measurement": true, "attempts": 3, "gpu_slots": 1
    },
    "manual": {
      "access": "window", "preempts": true,
      "human_prompt": {"en": "Check the preview", "pl": "Sprawdź podgląd"}
    }
  },
  "recipes": {
    "check": {"type": "job", "cwd": "/srv/project", "argv": ["/usr/bin/python3", "-m", "unittest"]}
  }
}
```

- Types and recipes are project-local. Add a project to the appropriate principal's
  `projects` list or issue a credential for that project. Use `--project ID` and
  `--type ID`. Increment the project version when policy changes. A queued job keeps
  the resolved type, command and version. Names and labels have no scheduling power.
- Resource fields `cores`, `mem_gb` and `gpu_slots` are minima. The default allows
  upward overrides within capacity. Supply `overrides: []` to lock all three.
  `--exclusive-reason "Why"` can strengthen isolation (see [exclusive access](#exclusive-access)).
  `light: true` makes the type's jobs [light](#light-work) by default. A light type must
  be shared and cannot preempt or use an off-screen slot. The legacy `access: "window"` policy
  retains its exclusive reservation and requires an operator, as do preempting types.
  An exclusive measurement cannot opt into preemption as a victim.
- Set `offscreen: true` for types sharing the optional machine `offscreen_limit`.
  `human_processes` and `measurement_conflicts` are optional arrays of exact process
  names, matched case-insensitively outside supervised jobs. A configured human
  process blocks new ordinary roots. Contaminated measurements record conflicting
  PIDs and repeat up to `attempts` total. Unconfirmed outcomes never retry by guess.
- Use `omq run --window` to describe a visible application. Only `--manual` invites
  a person to act. Combine both flags for a hands-on test with a visible window.
  The corresponding submission and MCP fields are `window` and `manual`, both booleans.
  Manual jobs run exclusively and cannot be restarted by preemption. The optional
  type prompt supplies text only for manual jobs. Only an operator's explicit manual
  request under the foreground policy may bypass a pause or the personal reserve.
- A job that only needs an answer can use `--review "Question" --impact "Effect"`. It waits without a grant. Answer
  in the worker conversation. Only then should the worker confirm the matching
  revision with `omq answered ID --question-revision N`. The panel cannot grant consent.
- Optional host settings include `reserve_gb`, `long_exclusive_seconds` and
  `keep_logs`. Static principals can set `min_priority` and `max_priority`.
  Defaults are −9 through 9 for agents and −99 through 99 for operators.

## Exclusive access

A type with `access: "exclusive"` (every measurement) or `"window"`, and every
manual job, is exclusive by configuration and needs no explanation. Any other
job that asks for the whole machine must say why. Pass `--exclusive-reason
"Why"` to `omq run`, `exclusive_reason` to HTTP or MCP `queue_submit`. The reason
implies exclusive access. `exclusive: true` without it is refused before a
ticket exists, as is a reason together with `exclusive: false`. The reason is one
printable line of up to 240 characters. The job record carries it as
`exclusive_reason` in the snapshot, the job and the history, and the panel shows it
on the job card and in history. A type that is exclusive by configuration may
still record a reason. Tickets accepted before this rule keep their access, and an
identical retry of such a submission returns its original ticket.

## Light work

Some work is a single short step: a configure run, one compiler call or a few
tests. Waiting behind builds and measurements costs more than it saves. Submit it
as light with `omq run --light`, `light: true` over HTTP or MCP, or give its type
`light: true`. An explicit `light: false` overrides the type.

- A light job gets a ticket and appears as running in the snapshot, the panel and
  the history. It starts on the next scheduling step and reserves nothing. Pauses,
  human activity, the RAM floor, exclusive jobs and earlier reservations do not hold
  it back, and no other job waits for it or preempts it.
- The supervisor starts the command at the lowest CPU priority: niceness 19 on
  POSIX and the Idle priority class on Windows. Where Python exposes it, a macOS
  job also enters the background band. Child processes inherit the priority. If
  the OS refuses, the command still runs at the default priority.
- A light job declares at most 2 cores, 2 GiB of RAM, no GPU and an estimate of at
  most 300 seconds. It cannot be manual, exclusive, a window, off-screen, nested or
  dependent, and it cannot ask for a review. At most six light jobs run at
  once. Otherwise it is queued as ordinary work. The record then
  carries `light: false` and `light_declined` with the reason, and the CLI prints it.
- A ticket refused only because six light jobs already run also carries
  `light_deferred: true`. While it waits, the first step with a free light slot
  makes it light again with the same ticket number, submission time and priority.
  It must still meet the other limits, including an estimate edited in the meantime.
  While a manual job or a measurement runs, it keeps waiting as ordinary work. A
  deferred ticket that finds free resources first simply starts as ordinary work.
- Work that runs longer than 300 seconds turns into ordinary running work. The
  record gets `light_converted: true`, and admission counts its reservation from
  then on. The command keeps its low priority.
- The service stops light work whose processes hold 4 GiB of unique RAM, twice
  the most it may declare, because admission never counted that memory. The job
  fails, and `light_stopped` and the CLI say to submit it as ordinary work with the
  RAM it needs. Work that already turned ordinary is not stopped. Shared pages and
  processes the service cannot read do not count.
- An exclusive or manual job that runs beside light work lists those tickets in
  `light_overlap`. The light job lists them in `overlapped`. Light processes
  are supervised, so they never contaminate a measurement.
- A light job cannot start nested queue jobs until it turns ordinary. Submit
  such a parent as ordinary work.
- The forecast counts no reservation for light work. It ignores the later switch
  to ordinary work.

## Control a machine

| Command | Effect |
| --- | --- |
| `omq status`, `omq forecast` | Read reservations, measured machine load and projected start and finish times, including missing estimates and remaining exclusive work. |
| `omq mode priority` | Balanced (default). Add one point per five minutes of waiting. The highest score wins, then the earliest ticket. |
| `omq mode strict` | Strict priority. The highest base number wins, then the earliest ticket. Lower-priority jobs may wait indefinitely. |
| `omq mode shortest` | Prefer shorter known estimates with a waiting-time credit. Unknown durations follow known ones. |
| `omq mode throughput` | Greedily fill available CPU, RAM, GPU and off-screen slots, accounting for waiting time. |
| `omq headroom --cpu 25 --ram 4` | Keep 25 percent of logical CPUs and at least 4 GiB available for the user when admitting ordinary jobs. Applies to future grants. A new job over the remaining limit is refused with that limit. A waiting job that stops fitting stays queued with the reason and holds no other job back. |
| `omq blocks --exclusive 15 --shared 20` | Set the work block lengths in whole minutes from 1 to 1440. These are the defaults. Applies to future grants. |
| `omq priority ID VALUE` | Change a waiting job. |
| `omq set-estimate ID SECONDS` | Set total runtime excluding waiting. Only a manual owner or panel edit can clear the value. |
| `omq set-estimate ID 120 --uncertainty 30%` | Change the estimate and margin together. Use `default` to follow the host again. |
| `omq uncertainty 20 30` | Set the host percentage and the minimum margin in seconds. |
| `omq reminder 15` | Remind the coordinator every 15 minutes while a running job has no estimate. |
| `omq cancel ID --reason "Superseded by another run"` | Withdraw the waiting job or ask its supervisor to stop the job tree. Check the final outcome. |
| `omq progress ID DONE TOTAL --stage "Label" --generation N` | Report actual completed units for a running attempt. |
| `omq history`, `omq estimate --profile NAME` | Inspect recent outcomes and ask for evidence from comparable runs. |
| `omq pause`, `omq resume` | Suspend or resume ordinary admissions. |
| `omq drain`, `omq accept` | Refuse or accept new roots. Already accepted work and its synchronous children can finish. |

`omq mode` reads the current setting. `status.scheduling_modes` lists the choices
available on this host. In both priority modes, an ordinary waiting ticket reports
`priority`, `priority_bonus` and `effective_priority` at the time of the snapshot.
Only the base value can be edited. The bonus is zero in strict mode. Use
`omq mode priority` to restore the default before rolling back to a version
that lacks strict priority.

Shortest and throughput protect jobs after fifteen minutes. Backfill respects
earlier reservations. All modes preserve review dependencies, child allowances
and exclusive execution. Only types explicitly marked `restartable` may be
preempted by an authorized preemptor or human hold. This stops and restarts a
command from the beginning. Use it only with safe repeatable work.

### Release gaps and work blocks

An exclusive ticket waits until the machine is empty. Until then the queue may
start a shared ticket in the **release gap**: the time until the latest expected
end of the running jobs, from their start and declared estimate. The shared
ticket needs a known estimate and free resources. Its estimate plus its margin
must end strictly inside the gap. With 60 seconds left and a 30-second margin a
29-second job starts and a 30-second job waits. Nobody uses the gap while a running
job has no estimate, is past its expected end or is being stopped, or while a manual
ticket waits. The queue also refuses a gap start that, by declared estimates, would
move the planned start of any exclusive ticket, for example through a changed
waiting bonus. This protects the current plan only. Early or late finishes, new
submissions and edits can still change it.

**Work blocks** alternate exclusive and shared work when both wait. The first
exclusive grant opens an exclusive block, 15 minutes by default. While shared work
waits, a further exclusive ticket must fit its estimate in what remains of that
block. Otherwise, or without an estimate, shared work goes first. The first shared
grant then opens a shared block, 20 minutes by default. When no shared work waits,
the next exclusive ticket can start at once. Without waiting exclusive tickets the
usual admission applies, and an empty queue ends the series. A boundary never
interrupts a running job, even one that outlasts its block. Manual work goes before
any block and children of running jobs can still finish their parent's work. Neither
opens a block. Within each group the selected mode and its waiting bonus still decide.

`status.blocks` holds `exclusive_minutes` and `shared_minutes`, with
`blocks_author` and `blocks_at` after the first change. `status.block` is the
current `phase` (`exclusive` or `shared`) and its start in Unix seconds as `since`,
or `null`. A daemon upgraded while an exclusive job runs counts that job's start as
the first block. Waiting reasons name `Exclusive block`, `Shared block` or
`Protecting a planned exclusive start`. The forecast replays the same gaps,
margins and block boundaries.

For example, suppose the host has 9 GiB available, the user keeps 2 GiB and a
running job has reserved 8 GiB. If the OS confirms 6 GiB of unique memory for
that job, the remaining commitment is 2 GiB. At most 5 GiB is left for another
job, subject to the configured capacity. Unverifiable memory stays reserved.
These numbers guide admission. Programs can still exceed their declared use.

The snapshot includes `status.activity`. Hourly success counts cover the last
24 hours, oldest bucket first. The last bucket is the most recent 60 minutes.
Terminal records count once each. Median wait is measured to first start.
The accuracy sample includes successful tickets with an original estimate.
Absolute percentage error divides the absolute difference by that estimate.
Elapsed runtime includes the cost of a repeat attempt. History reports the
number of samples, the share within 20%, overruns and separate terminal counts.

## Estimate intervals

Give a duration for one attempt and optionally specify the expected variation
with `omq run --estimate 120 --uncertainty 30% -- PROGRAM`. Whole percentages
from 0 to 100 and whole seconds from `0s` to `999999999s` are accepted. Use no
spaces or leading zeros. Percentages round up to a second. A custom value
replaces both host limits. Without one, the machine uses the larger of 20%
and 30 seconds initially. The lower endpoint never falls below zero.

HTTP submissions and MCP `queue_submit` take `estimate` and optional
`uncertainty`. An edit uses `estimate_seconds` and the current job version
as `revision` with `queue_set_estimate` or `POST /v1/jobs/ID/estimate`.
Omitting the margin preserves the current choice. Use `null` to reset it.
The panel submits the prior estimate and prior margin with the edit.
Snapshots carry `uncertainty` (null for automatic), `uncertainty_seconds`,
`estimate_min_seconds` and `estimate_max_seconds`. The duration stays central
for admission. `forecast_min_seconds` and `forecast_max_seconds` span three
simulations using the endpoints and central durations. They account for
parallel work and indicate possible finish times. A missing duration,
pause, blocked workload or expired interval can leave these fields unknown.

An operator can change the default with `POST /v1/uncertainty` or its panel
alias `/api/uncertainty`. Use the latest settings revision and observed value.

```json
{"revision":3,"previous":{"percent":20,"minimum_seconds":30},"uncertainty_defaults":{"percent":15,"minimum_seconds":10}}
```

The change applies to active and waiting jobs without an override. The
snapshot exposes `status.uncertainty_defaults`, `uncertainty_author` and
`uncertainty_at`. Each result records the original and final margins in seconds,
`within_initial_estimate`, `within_estimate` and `attempt_runtime_seconds`.
These comparisons use the final attempt only. The rolling 24-hour
`activity.interval_hits` and `activity.interval_samples` count successful
outcomes with a recorded original interval. Changes to the host default
leave earlier samples intact.

## Runtime alerts

The daemon checks running attempts once a second, even with no panel attached.
At 120 seconds with a 30% margin, 156 seconds is still in range. The
first late sample is at 157 seconds. `overdue_seconds` counts only time
beyond that upper bound. A retry has a fresh clock. Saving the same value again does
not repeat an alert. When no time is supplied, reminders start at the
configured interval after start or clearing the estimate. The next interval
runs from the previous notice. A shorter interval can make a reminder due
immediately. A missed interval does not produce a burst of messages.

The default is 10 minutes per machine. To change it, use `omq reminder N`,
the [panel](PLUGIN.md), or authenticated `POST /v1/reminder` with
`{"reminder_minutes":15,"previous":10,"revision":3}`. Read the actual settings
revision first. The panel alias is `/api/reminder`. The snapshot reports
`status.reminder_minutes`, `reminder_author` and `reminder_at`. Running jobs
may include `timing_alert` (`unestimated` or `overdue`) and `overdue_seconds`.

For Orca delivery, set `OMQ_ORCA_CLI` to the absolute path of a trusted Orca
CLI in the **daemon's** environment. Make sure that process can contact the
Orca runtime that owns the worker. Bind each agent credential to the real
dispatch when issuing it. The daemon looks up that dispatch's Run before
sending an escalation. Owners and orchestrators may also supply a dispatch.
An agent's unverified claim cannot select a recipient. For submissions
without a dispatch only, an operator may set `OMQ_ORCA_RUN` to a Run ID.
No job can supply an executable or destination for alert delivery.

Check the `runtime_alert` event and the job's `runtime_notice`. Delivery is
`local` without a configured transport or trusted destination, `sent` after
CLI confirmation, or `retry` after transport failure. A failed delivery is
rechecked after 30 seconds. SQLite preserves completed notices across
restarts. An interruption between external delivery and acknowledgment can
produce a duplicate. Compare ticket, attempt and estimate before acting.
Delivery runs outside the SQLite transaction and never cancels a job.

For explicit cancellation, use the authorized CLI or `POST /v1/jobs/ID/cancel`
with the current ticket `revision` and a short `reason`. The ticket records
`cancelled_by`, `cancel_at` and `cancel_reason`. Check the process outcome
before treating resources as free. See the [response procedure](AGENT-WORKFLOW.md#respond-to-a-runtime-alert).

## Connect Orca and agents

Start the daemon first. From the repository root, prepare a copy without workspace
access in a private folder and inspect the requested permissions before loading it.

```sh
plugin="$HOME/.omq/plugin"
node configure.mjs "$HOME/.omq/orca.json" --no-navigation --output "$plugin"
orca plugin validate "$plugin" --json
orca plugin dev load "$plugin" --json
orca plugin open local.machine-queue --panel queue --json
```

Follow [the permission and installation guide](PLUGIN.md). The descriptor
points to the runtime and panel credential by path. Credentials stay on that
machine. The worker uses loopback for local access and an approved paired worker
for remote access. The plugin cannot install, replace or restart this daemon.
Install on each participating host separately. A remote outage never redirects
writes to the local queue. A restarted daemon invalidates open edit revisions.

Use **one MCP endpoint per host**. For a stdio client, configure the installed
executable with `--home PATH --client alice mcp`. This bridge forwards JSON-RPC
to the existing service, proving its principal on every message as below, and
exits with the client. The daemon accepts no bearer token, so HTTP-only MCP
clients use this bridge too. See
[Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
and [tool discovery](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).
Use `tools/list` to discover role-specific inputs. No arbitrary commands, environment,
working directory or console input are exposed as MCP tools. Submit approved recipes
with `queue_submit`. Read the machine and instance from `queue_snapshot` and
choose an available recipe. An example argument object follows.

```json
{
  "machine": "demo",
  "instance": "current-instance",
  "recipe": "check",
  "key": "april-check-1",
  "name": "Check invoice totals",
  "description": "Compare invoice totals with the monthly report. List mismatches before export.",
  "priority": 1,
  "estimate": 90,
  "uncertainty": "15s"
}
```

All MCP submissions, dispatched jobs and agent or orchestrator HTTP submissions require a readable
`name` (up to 64 characters), a plain-language `description` (one to five sentences)
and a positive integer `estimate` in seconds. The restrictions also apply to
agent CLI runs. Use the operator's language and omit private details. The
daemon validates these fields before issuing a new ticket. It refuses a name,
description or exclusive reason with a question mark inside a word, such as
`Pr?ba`, or a U+FFFD replacement character. These usually mean letters were lost
on the way. Windows PowerShell 5.1 pipes text to other programs as ASCII. Pass the
text as an argument or an environment variable, or first set
`$OutputEncoding = [Text.UTF8Encoding]::new($false)`. A question mark at the end
of a sentence passes. The project setting
`require_estimate` can extend the estimate requirement to manual owner jobs.
An agent can replace an estimate with another positive total. A stale mutation
requires a new observation. See [agent examples](AGENT-WORKFLOW.md).

## HTTP reference

Use the exact `127.0.0.1` host and port in `runtime.json`, a proof of the chosen
credential, and `X-OMQ-Machine` and `X-OMQ-Instance` from that runtime.
The latter two headers apply to ordinary HTTP. MCP tools carry the binding in
mutation arguments. No browser Origin, redirects or chunked requests. Send UTF-8
JSON bodies of at most 1 MiB. A malformed request returns 400, an unauthorized
operation 403 and a stale revision or generation 409 where applicable.

Every request proves its credential without sending it. First take a single-use
challenge from `GET /v1/challenge`, which needs no credential:
`{"challenge": "<22 URL-safe characters>"}`. It expires after 30 seconds and at
most 512 are open at once. Then send

```text
Authorization: OMQ-Proof id=<principal>, challenge=<c>, nonce=<n>, proof=<hex>
```

where `<principal>` is the principal's name (`owner`, `panel`, an issued agent),
`<n>` is 22 random URL-safe characters and `proof` is HMAC-SHA256 keyed with the
verifier, `sha256_hex(token)`, over the lines `omq proof v1`, `client`, the
principal, the challenge, the nonce, the method and the request target with its
query. The job channel uses `id=lease` and the verifier of the attempt's lease
token; it is accepted only on `POST` to its own ticket's `/start`, `/heartbeat`,
`/console` and `/release`. A missing, reused or expired challenge, an unknown or
revoked principal and a wrong proof return 403. Every reply after authentication,
including a refusal or a stale instance, carries `X-OMQ-Proof`: the same HMAC over
`omq proof v1`, `server`, the principal, the challenge and the nonce. Clients drop
any reply without a valid `X-OMQ-Proof`, so a listener that took the port learns
nothing it can reuse and is never believed. There is no bearer token. The
`omq` CLI, the stdio MCP bridge, supervisors and the panel all do this.

A nested submission (`POST /v1/jobs` with `"parent": {"ticket": T, "generation": G}`)
also proves the scoped handle its parent's supervisor gave it in `OMQ_PARENT_HANDLE`.
It never sends the handle or its digest. It adds

```text
X-OMQ-Parent: <hex>
```

an HMAC-SHA256 keyed with `sha256_hex(handle)`, which the daemon already stores in
the parent's lease, over the lines `omq proof v1`, `parent`, the principal, the
challenge and nonce of the same `Authorization`, the method, the request target,
`T` and `G`. The spent challenge makes it single use, and it holds for that ticket
and generation only. A body with `parent.handle`, a missing or wrong proof returns
400 or 403. The daemon still requires the caller to descend from the parent's process.

| Endpoint | Contract |
| --- | --- |
| `GET /v1/health`, `/v1/snapshot`, `/v1/forecast`, `/v1/history` | Current identity, role-scoped jobs, machine forecast and recent outcomes. |
| `GET /v1/events?after=N` | Operator cursor. After 409, reread the snapshot and resume from `status.sequence`. |
| `POST /v1/jobs` | Supply the job fields above. Identical retries return the same ticket. Changed content, including a changed description, under the same principal and key conflicts. |
| `GET /v1/jobs/ID`, `/v1/jobs/ID/logs?offset=N` | Ticket and attempts, or a base64 log page and next byte offset. A retired log returns 410. Add `wait=S` to hold the read (see below). |
| `POST /v1/jobs/ID/priority`, `/estimate`, `/review`, `/progress`, `/cancel` | Conditional edits using the ticket version as `revision`. Progress also carries the attempt generation. |
| `POST /v1/jobs/ID/attach`, `/input`, `/detach` | One volatile keyboard session per attempt. Input frames carry a strictly increasing serial. |
| `GET /v1/challenge` | A single-use challenge for the next proof. No credential. |
| `POST /v1/jobs/ID/start`, `/heartbeat`, `/console`, `/release` | Private supervisor channel proving the attempt-scoped lease (`id=lease`). |
| `POST /v1/mode`, `/headroom`, `/blocks`, `/reminder`, `/uncertainty`, `/paused`, `/draining` | Machine settings using `status.revision`. |
| `POST /v1/agents`, `/revoke`, `/backup` | Owner administration. |
| `POST /v1/estimates`, `/inventory` | Read comparable durations or report an authorized dispatch inventory. |
| `GET /api/snapshot`, `/api/graph`, `/api/problems` | Panel views. |
| `POST /api/end-manual` | Stop a running manual job with `can_end_manual` set. Send its `ticket`, `pid`, `since` and current job version as `revision`. A 204 accepts the request. A stale card returns 409. |
| `POST /api/priority`, `/api/estimate`, `/api/mode`, `/api/headroom`, `/api/blocks`, `/api/reminder`, `/api/uncertainty`, `/api/inventory` | Panel operations using the same validators. `/api/blocks` takes `blocks` and the observed `previous` pair. Success returns 204. |

### Held reads

A waiting client does not poll. `GET /v1/jobs/ID?version=V&wait=S` returns once the ticket's
`version` differs from `V`. `GET /v1/jobs/ID/logs?offset=N&wait=S` returns once the log has
bytes past `N` or the job is terminal or its log retired. Either returns after at most `S`
seconds, an integer from 0 to 25, with whatever is current then. The reply, its status and its
`X-OMQ-Proof` are exactly those of the same read without `wait`. The request is proved and its
challenge spent before the hold, access to the ticket is checked before it and the principal is
identified again after it, so a hold uses no open challenge, outlives no revocation and tells a
caller nothing it could not learn by reading again. A committed change wakes held reads at
once. Log output written by the supervisor wakes them within one service tick (0.1 s).

At most 200 reads are held at once, each on one handler thread. A read beyond that bound,
and every read while the service stops, is answered at once. `omq run`, `omq wait` and
`omq logs --follow` hold each read for a random 12 to 25 seconds and read again at once when
it returns unchanged after the hold. A reply that came back sooner unchanged, for example from
a full service, is followed by a random pause of half to all of an interval that starts at
0.1 s and doubles up to 2 s. The random draws keep clients started together from waking in
step. A nested `omq run` needs no wake-up: the service loop admits it on its next tick. A daemon without held reads refuses
the unknown `wait` field with 400. The client then reads without it and paces itself the same
way. `omq logs` without `--follow`, `attach` and the panel never hold a read.

## Failure and recovery

1. The daemon commits a grant in SQLite WAL before starting a supervisor. It
   registers the blocked bootstrap's PID and creation time before sending the
   requested command. Each start is generation-specific. A crash with uncertain
   execution cannot trigger automatic duplicate execution.
2. The supervisor renews a 12-second lease every two seconds. A brief daemon
   restart can recover the same process or its authenticated completion receipt.
   A prolonged loss causes the supervisor to stop the tree. The daemon reconciles
   ambiguous exits as `unconfirmed`. Inspect the result, retained logs and external
   side effects before authorizing a fresh submission. A host reboot cannot resume
   an arbitrary in-memory process.
3. On POSIX, commands must remain in their supervised session. A program that
   deliberately creates a new session needs a separate containment strategy.
   Windows uses [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
   with [kill on close](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information).
   Failure to establish Windows containment prevents command launch.
4. Plugin loss leaves the scheduler and every command independent. A missing
   dispatch becomes an ownership warning after 90 seconds, or sooner on confirmed
   termination. The supervisor continues. Review an orphan before cancelling it.
5. The event window holds 1,000 entries. The recent history API shows 50 results.
   By default the latest 50 tickets retain combined output, capped at 16 MiB per
   attempt. Older outcomes and idempotency records remain in SQLite. Protect and
   monitor the size of the home. Explicit command arguments and environment
   values persist in the active payload. Completion clears that field.
6. For backup or upgrade run `omq drain`, resolve pending reviews, check that
   `omq status` as owner shows no active or waiting jobs, then run `omq backup NAME`.
   Keep the private credentials, policy and any needed log artifacts separately.
   Stop the service and its OS supervisor before restoring a database. Restore a
   consistent *drained* home with the matching machine identity into a clean
   directory. Keep old WAL files out. Check `health` and `status` before `accept`.
   Never restore a live grant as new work or run a restored copy alongside its source.

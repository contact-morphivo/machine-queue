# A durable queue for each machine

The standalone service, CLI, authenticated MCP endpoint and sidebar adapter are
implemented in this repository. [SERVICE.md](SERVICE.md) is the reference for
the current behavior. This document describes the design and rollout goals.
Automated remote installation, project-specific migrations, native Windows
terminal emulation and recovery of arbitrary process memory remain outside
the first standalone implementation. See the [glossary](ARCHITECTURE.md).

## Scope

Run one daemon per machine and trust boundary. Editors, command line clients, agents,
and workers from different checkouts compete for the same resources. Pairing in Orca
provides a route to an approved plugin worker. The machine identity belongs to
the queue database. The scheduler continues working if the panel
is closed. The machine owns all grants, measurements, sequence numbers and time.

```mermaid
flowchart LR
  A[Agent terminal] --> C[omq CLI]
  C -->|submit, follow logs, wait, cancel| D[Machine daemon]
  A -->|Streamable HTTP /mcp| D
  D -->|all grants| J[Supervised local runner, command and log]
  J -->|renew reservation and report outcome| D
  D --> Q[(Local SQLite, WAL)]
  D --> R[Resource admission]
  R --> H[Project policy]
  P[Panel] -->|approved Orca transport| W[Worker on that machine]
  W -->|loopback HTTP| D
  D -->|events and forecast| W
```

## One authority per machine

The daemon serves the panel API and **one MCP endpoint** at `/mcp` on the same host.
An operator connects each client using a scoped credential over loopback or
the `omq mcp` stdio bridge. An agent never launches another scheduler. Closing
Orca, opening another project or losing the dashboard cannot change an active grant.
Without Orca a local CLI still uses the same service. An unavailable service cannot be
silently replaced by an independent queue. Bind the agent endpoint to loopback, check
the host and origin, and authenticate callers before allowing operations. No arbitrary
command execution is available over MCP.

Each transport decodes a typed request and calls the same handlers. The machine owner
defines capacity, limits, allowed priorities per role, protected system workloads and
the active scheduling mode. A project may declare **versioned data** for job types,
localized names, resource defaults, supported overrides and workload profiles. Use a
stable project ID and type ID. Never parse an arbitrary task title as a system privilege.
Check caller identity and project membership first. Reject unknown named types, unsafe
overrides and out-of-policy priorities, then persist the resolved request and policy
version. An untyped request gets the safe host defaults. A reported dispatch ID alone
is evidence for navigation, never an operator credential.

For example, project A may define `bench` as an exclusive measurement and project B
may define `bench` as a shared two-core test. Both consume the same machine budget.
On an eight-core host, a six-core job can coexist with a two-core job if memory, GPU,
dependencies and prior reservations permit it. An exclusive job blocks both projects.
Changing the display name or opening a second worktree cannot change these facts.

Preemption is a separate, disabled-by-default permission. The current service
supports restart from the beginning for jobs explicitly marked `restartable`.
The incoming request must have preemption authority or come from a human hold.
Capacity stays reserved until the old process tree exits. Checkpointing and
resuming a suspended process would require a separate project contract.

Human review is an explicit dependency. Persist a reminder with the question,
requester, affected work, host, project, dispatch and revision. Wait without a
resource grant. Provide per-machine and aggregate lists linking to the requesting
worker in Orca. The person answers in that conversation. The worker must receive
the explicit answer for that revision before continuing. Dismissing a reminder
cannot authorize a submission or release a dependency. An unavailable or ambiguous
owner leaves the question visibly unresolved. History shows
the durable outcome, wait and runtime, original and last estimate, recorded owner
and attempt count. An unconfirmed disappearance cannot produce a success record.

Some human interactions require a running process. A submitter sets `manual`
to invite a person. The service gives this job exclusive access and reports its
owner and affected tickets. A visible window, interactive console or localized
prompt alone never implies a human is needed. A manual job under an authorized
foreground policy may use the operator's reserved capacity.
Expose both kinds of request in one inbox across hosts and label the difference.
Closing a conversation cannot release resources. Release follows confirmation
that the supervised workload has exited, including its descendants.

An agent submits an idempotency key and authenticated ownership context. The service
owns submission, admission, launching, observation and the result for every job.
Repeating the same submission
returns the original result, while different content under that key returns a conflict.
A missing identity in a required Orca project fails before admission. Ordinary local
clients use their own authenticated identity. The same supervision contract applies to
every job. Unknown states are visible and never interpreted as success.

## Modes and estimates

One host has one mode. The local operator can select it per machine or apply a selection
to a frozen list of machines. Show mixed modes and list each acknowledged, refused,
unreachable or uncertain outcome. Read back before retrying. No implicit rollback, no
delayed write after reconnect and no remote choice about other machines. A mode change
affects future admissions only. Allow the designated orchestrator to propose
the same edit as the panel through the host's MCP server. Check host authorization
and the expected revision under the writer transaction. Record authenticated
actor, old and new values and timestamp. Reject stale edits from either client.

The user can set aside a percentage of logical CPU and a RAM floor per host.
Apply the stricter of the requested and system RAM floors. Round the retained
CPU share up. With 28 logical processors and a 25% allowance, schedule up to
21. Admission and forecast use the same budget in all modes. Display measured
usage separately. A smaller budget affects the next grants and never silently
kills current work. A child may reuse an existing grant, and additional
resources need a fresh check. Show a clear reason if a request exceeds the
budget. Do not let an agent silently lower the user's reserve.

- `priority` (Balanced, the default) adds waiting credit to the base priority.
- `strict` (Strict priority) uses the base value without a waiting bonus. Both
  priority modes give the highest score precedence and break ties by earlier
  ticket. Continuous higher-priority arrivals can starve other jobs in strict mode.
- `shortest` prefers known short runtimes, gives waiting jobs time credit and protects
  long and unestimated jobs after a bounded wait.
- `throughput` greedily fits normalized CPU, memory and GPU demand into current spare
  capacity while preserving protected requests. Re-evaluate after each grant.

All modes share the human override, nested borrowing, exclusivity and reservation
rules. They also share release-gap backfill and machine-wide work blocks that alternate
exclusive and shared work when both wait, with lengths set per machine
([details](SERVICE.md#release-gaps-and-work-blocks)). A host-supplied simulation produces the only forecast used for scheduling.
Keep queue wait outside runtime. A changed estimate replaces the expected **total**
runtime, including the part already spent running. It never grants permission to run.
Show an unknown finish when an estimate is missing or exceeded.

The daemon owns the runtime clock and persists its most recent notice for
each running attempt. Crossing the upper endpoint of the declared interval
records a local alert. Delivery to an Orca Run requires a configured transport,
a trusted destination and an accepted sender. The agent can choose a percentage or a duration
in seconds. The machine defaults to 20% with a 30-second floor. Admission uses
the center and separate simulations show the effect of shorter and longer
durations on parallel jobs. The history score compares the final attempt with
the first recorded interval. A missing duration triggers reminders at a machine-specific interval
(ten minutes by default). A new estimate replaces the deadline. The panel
displays the warning and edits the shared interval without owning delivery.
The coordinator checks the worker, revises the estimate or explicitly stops
the job tree with an audited reason. A late job cannot cancel itself through
this mechanism. See [runtime alerts](SERVICE.md#runtime-alerts).

`omq estimate` and the read-only MCP tool `queue_estimate` return a median, observed range, sample
count and provenance for comparable, successful attempts on this host. Match the project,
type, profile, workload size and resource bucket. Reject contaminated attempts, cancellations,
ambiguous disappearance and stale profiles. With too little evidence return no time.
If the workload has comparable units, return the unit rate and allow an explicit size.
Store the source and uncertainty of an accepted estimate. Use real completed units to
refine a projection without presenting elapsed time as progress. Never automatically
change scheduling order on the strength of an unconfirmed suggestion.

Choose **Python 3 with standard-library `sqlite3`** for the daemon and CLI. Our current
provider hosts already run Python. The process lifetime, interpreter and database format
can be tested and upgraded independently of the editor. Package a pinned interpreter
per target when deployments need it. Keep the protocol and fixtures independent of
Python objects. Node with `node:sqlite` would share TypeScript with the plugin, but would
couple rollout to a suitable Node binary on every host and require isolating synchronous
database calls from event handling. The Node worker stays a small adapter.

## Operating requirements

Detached execution is implemented. Closing a submitting shell must never kill a
detached measurement. Retest command ownership and recovery on every target
platform before rollout. The following requirements also guide future integration
with editors and external providers.

Preserve the aggregate read for all hosts with separate sample times and reachability,
exclusive measurement isolation, CPU, RAM and GPU reservations, live reprioritization
and the dependency graph with cycle detection. A previous 28-way load on ten cores and
a real parent/child cycle motivate regression fixtures. Keep separate machine budgets
and clocks even when showing both in one response.

1. Reconcile dispatch ownership with Orca. A missing heartbeat or an unavailable Orca
   inventory starts an **unconfirmed** period. A confirmed terminal dispatch or expired
   grace period marks an orphan and emits a deduplicated event to its coordinator.
   Record the last confirmed assignment. Losing an agent cannot prove its child exited.
   Keep a detached lease until cancellation, actual completion or explicit reassignment.
2. Show remaining exclusive runtime, missing estimates, groups of long exclusive jobs
   submitted by one worker and the predicted start of the first shared job. Make the
   long-job threshold a host setting. Nine exclusive measurements can occupy a host
   for hours. Flag that cost without silently weakening measurement isolation.
3. Accept the full set of independent planned jobs up front, including dependencies,
   priorities and estimated durations. The host can fill idle capacity while the
   coordinator follows all jobs from one observation.
4. An unlocked traversal of individual files can see half an admission, lose a waiting
   entry during a rename or combine different generations. SQLite transactions and a
   single writer must publish a consistent snapshot with a sequence number.

## Command lifetime

```sh
omq run --name "Test a worker" --description "Print a marker to check execution." --estimate 5 -- python -c "print('done')"
omq run --detach --name "Read a report" --description "Check that the report is ready." --estimate 10 -- python -c "print('ready')"
omq wait <id>
omq logs <id> [--follow]
omq cancel <id> --reason "Superseded by another run"
```

- **One execution path**. The daemon accepts an idempotent submission, durably records
  intent and starts a supervised local runner for every job. Only authenticated local
  clients can submit a private argument vector, working directory and environment.
  MCP selects operator-approved recipes and validated parameters. Never pass a command
  through the LAN dashboard. A confirmed spawn failure releases immediately. An
  ambiguous launch requires reconciliation, even when the requester retries.
- **Foreground**. Follow the durable log cursor and wait for a result with bounded
  requests. Disconnection, terminal close and Ctrl+C on the ordinary observer stop observation.
  They cannot cancel or relaunch a job. Only explicit cancellation stops the process
  tree and waits for termination before the reservation is released.
- **Interactive**. A supervisor owns an input channel from launch. The submitting
  principal or owner may attach via a single-writer, generation-bound session. A
  terminal interrupt can reach the command. Detachment leaves its resources intact.
  Old input must never replay on reconnect or reach another attempt.
- **Detached**. Closing a submitting shell once killed a measurement just after loading
  its workload. The client must be able to exit as soon as the daemon has durably accepted
  this request and returned its ID, including before admission. Only a local, authorized
  runner may execute a command. A separate local runner owns the working directory, process tree,
  stdin policy, bounded stdout and stderr logs, result metadata and exit code. The child has
  an independent session or Windows process supervision independent of the client terminal.
  The editor, panel and submitting shell can all exit. `omq wait` returns the final result
  and mirrors the exit code. `omq logs` reads a bounded stream by cursor, including after
  completion. Disconnecting a reader never cancels a job. Only explicit cancellation or
  policy stops it. Treat logs and arguments as private. Never pass secrets on a command line.
- **Nested work**. A synchronous child of either mode runs in the foreground. An inherited
  scoped handle identifies its live parent, machine and lease generation. Verify possession
  by a per-request proof (the handle never travels) and the process lineage locally. Record the dependency and borrow the parent's resources
  without a second reservation. Simultaneous siblings share the allowance. An excess request
  is rejected to avoid a deadlock. Disallow
  detached children borrowing a temporary parent lease. A child cannot release its parent.
  Detect cycles before waiting and show the closed path in the panel.

## Durability and ownership

Use one **local SQLite database with WAL** per daemon. The daemon is the only writer.
Clients use the API. Use a single-instance lock, restrictive filesystem permissions,
foreign keys, versioned schema migrations, explicit durability for grants and completion,
bounded busy handling, checkpoints and retention for events and logs. A backup includes
a consistent snapshot of committed WAL contents. Avoid network filesystems and a shared
database between machines.

| Table | Durable facts |
| --- | --- |
| `jobs` | Machine, job ID, unique idempotency key and requester, enqueue sequence, state, mode, parent, requested resources, base priority, timestamps, estimate, work units |
| `principals` | Credential verifier and scope, including the permitted project and optional assignment |
| `host`, `settings` | Stable queue identity and machine settings |
| `leases` | Job, generation, owner identity, grant and last heartbeat, expiry and resource accounting root |
| `attempts` | Attempt ID, launch intent, process identity including start time, end time, exit code, outcome, contamination and artifact references |
| `events` | Ordered change sequence with job, attempt, timestamp, actor and reason for reconnect, diagnosis and auditing |

Serialize admission and grants with a short write transaction. Read the eligible jobs,
apply the single admission component and the latest capacity sample, write the lease,
advance state and append a sequenced event atomically. Never hold the transaction while
waiting on a command or network. A unique active generation per reservation and a monotonic
sequence prevent duplicate grants. Store only a verifier for renewal credentials.

A ticket goes from waiting through granted and running to succeeded, failed or cancelled.
A missed runner heartbeat expires the right to start additional work. Keep the renewal period
comfortably below the timeout, use an injected monotonic clock for live deadlines and
persist wall time plus a boot identity for recovery. Reject expired, replayed and
wrong-generation renewals. Distinguish a live but unreachable client from a completed job.
On expiry fence the old owner, terminate or reconcile its process tree and then reuse
capacity. A surviving child must be accounted for before the reservation is released.

On daemon restart, reconcile every launch intent against process identity and the
supervisor's durable completion record. A recycled PID is insufficient. Mark uncertain
attempts as needing reconciliation and keep conflicting resources unavailable. Never
blindly run an uncertain command twice. Persist terminal status and release resources in
one transaction. On upgrade drain existing detached work or transfer ownership to a
compatible supervisor before stopping the old daemon.

## Scheduling and feedback

One deterministic admission function consumes requests, measured availability, policy
and an injected clock. Apply the host's current ranking mode and use queue sequence
to break ties. Preserve earlier reservations during backfill. A start inside the release gap of a
waiting exclusive job must not move any planned exclusive start. Synchronous descendants
must be able to finish their parent's reservation. Forecasts run the **same function**
on a copy with simulated completion, aging and work block boundary events. Return estimated start and finish,
parallel groups, assumptions, reason and sample sequence. If a duration is unknown, show
what starts after that ticket without assigning it a false finish. Report actual blocking
edges separately from projected order. Recompute on priority, capacity and policy changes.

Require agents to provide a human-readable display name, a one-to-five-sentence
description of the purpose and expected outcome, and a positive runtime estimate
in seconds. Keep both texts separate from the technical label and policy inputs.
Keep the original estimate immutable, record revisions,
and report the actual duration minus the original estimate after completion.
Agents can inspect individual outcomes by project, type, host and workload profile,
including reservations and attempts, then adjust for changes in the job. No
predictive model is required. Show the start time, actual interval, current time,
overrun and estimated remainder on the same axis. Do not equate time with progress.

Project hooks use a small typed interface. Keep project names, executable paths, sample
intervals and limits in project configuration. A hook reports its reason and evidence.

- Human activity takes precedence. Defer new background admissions and yield running
  work with a safe policy for that workload. Restore it only after the human is done.
- Mark measurements affected by competing work as contaminated. Preserve the failed
  attempt and logs, retry within the configured budget and expose exhaustion explicitly.
  In the [opening example](../README.md), three attempts took 56 minutes for an 18-minute estimate. Show the
  attempt number and limit, attempt start time, why the previous attempt was discarded
  and the observed competing GPU process IDs. Do not copy command lines or guess titles.
  Keep the original admission time. Recompute the projected end from the current attempt,
  suspend it during a wait for a free GPU and include retries in actual total runtime.
  Do not charge a hypothetical future retry before there is evidence of contamination.
- Limit concurrent off-screen games, memory headroom and GPU slots. A visible user
  session overrides these allowances. Account for work outside the queue when detectable.

## API for the panel and agents

The [HTTP reference](SERVICE.md#http-reference) lists the supported endpoints and
payload limits. CLI, MCP and panel operations share the service's permission and
revision checks. The host checks a machine ID, fresh service instance and the
applicable revision or attempt generation before accepting an edit. For example,
an authorized orchestrator and a panel can change the mode. If both act on
one revision, only the first change takes effect.

Use `tools/list` with the agent's own credential to discover the permitted MCP
operations. Keep command execution in approved recipes or explicitly authorized
local CLI sessions. A failed remote write never falls back to the local queue.
After losing a response, read the current ticket or replay an identical
submission with its original key.

## Deployment roadmap and migration

1. A future host installer could discover paired runtimes, verify
   a versioned package, stage it atomically, check compatibility and health, coordinate
   a drain and restore the previous executable on failure. The daemon needs an independent
   process supervisor to survive editor shutdown. Avoid relying on the editor worker's
   lifetime pipe for persistent detached jobs.
2. Current Orca lacks transparent distribution and headless lifecycle management on
   arbitrary paired hosts. Use a separately approved host installation and OS supervision
   until the API supports it. See [runtime constraints](../CLAUDE.md). Never replace an
   independently managed service or silently grant remote execution.
3. Before migrating an existing provider, replay a sanitized fixture offline. Compare
   admissions, nesting, human activity, resource limits, priority changes and retries.
   Import historical observations separately. Keep the old queue as the only authority
   until cutover.
4. Drain the legacy machine queue, verify no live leases, switch that host atomically,
   then implement the project's existing wrapper as a thin adapter around `omq`. Preserve existing
   arguments, environment for descendants, exit codes and terminal output. Avoid two
   schedulers granting the same host's resources. Roll back only after draining the new
   queue. Point the panel at the versioned source after capability negotiation.

## Acceptance tests before rollout

- Unit and component tests cover admission, SQLite transactions and restart, daemon
  protocol, CLI signal handling and ownership, project hooks, panel and plugin. Inject
  time, process identity, failures and capacity. Include every component in the ratchet.
- End to end, submit two clients for conflicting capacity. Check the reservation,
  grant, start, heartbeat, progress, nested borrowing and release. Verify that only one
  conflicting grant ever exists. Kill a foreground observer and ensure the job runs
  to completion. Lose the runner heartbeat and prove fencing, process reconciliation,
  descendant cleanup and eventual reuse. Reject a stale generation.
- Submit `--detach`, wait for the durable ID and terminate the submitting client and its
  shell while the child is blocked on a controlled fixture. Release the fixture, verify
  the job writes its result, reconnect from a fresh client, and assert `omq wait`,
  `omq logs` and the stored exit code. Repeat with the client gone before admission.
- Exercise priority with aging and backfill, human intervention, invalid measurements,
  retry exhaustion, off-screen limits, request replay and restart during launch.
  Race a panel edit with an orchestrator edit and require exactly one revision
  to win. Change the budget during a running job and verify later admission.
  Verify that a review holds nothing, a manual test retains its resources and
  a stopped worker cannot make an earlier prompt look approved.
- Use two independent daemons with overlapping ticket IDs and deliberately skewed clocks.
  Validate routing, reconnect, worker lookup, progress, snapshot sequence and isolation.
  Compare predicted groups to actual admission with fixed durations and no new arrivals.
- Use two projects with identical type names on one machine. Exercise every mode, host
  limits, an unknown duration, a forged dispatch and a lost submission reply. Disconnect
  one server during a bulk change, reconnect and check that no late write occurs.

# Queue instructions for coordinators and agents

Installations are opt-in. The plugin does not change an agent's prompts, global shell
configuration or repository instructions. A project can provide a policy in its own
`AGENTS.md` or `CLAUDE.md`. A coordinator can narrow the decision in the task specification
where the project permits. Carry that decision to every child assignment.

| Policy | Instruction to the worker |
| --- | --- |
| Inherit | Apply the closest project guide. This is the default. |
| Required | Use the project's queue for the stated workloads. If it is offline, report the blocker. |
| Optional | Use the queue when the task would compete for shared resources. |
| Off | Skip optional integration for this assignment. Keep any mandatory project safety or scheduling rules. |

Orca's current `orchestration worker-start` accepts a task specification. There is no
queue-specific flag. Use ordinary instructions in that field instead of relying on
user-entered messages or terminal-only launch hooks. The following text is designed
for copying into a project guide or dispatch.

> Use the project's queue for resource-intensive work. Submit planned independent
> runs together so the scheduler can use spare capacity. Include the assigned priority,
> resource request, workload profile, actual dispatch ID and estimated total runtime in
> seconds, excluding time in the queue. Prefer comparable measurements on this host.
> Use a priority from the operator's list. The default choices are low (`-1`),
> normal (`0`) and high (`1`). Use normal unless the coordinator specifies another level.
> Higher numbers mean higher priority. Let the host calculate any waiting bonus.
> Give **every** submission a readable name, a description of its purpose and
> expected result in one to five sentences, and your own estimate in whole
> seconds. Use the operator's language. For unfamiliar work, give a
> provisional duration, your assumptions and when you will revise it.
> Report the host, ticket, dispatch and real completed units at meaningful milestones.
> Answer a request for a new estimate immediately. Before the final report withdraw
> your waiting tickets and stop your own running work that is no longer needed.
> Never invent progress. Pass this policy to child assignments. Check the existing
> ticket before retrying after an ambiguous response.

### Share the priority choices

The coordinator can read the choices from the desktop that owns the panel.

```sh
orca plugin dev request local.machine-queue queue.priorities --json
```

Pass the returned names and values to workers, including those on paired hosts.
The list comes from that desktop's preferences. Another installation may have
different settings. An empty list means the configuration needs correction.
If the plugin is unavailable, use the levels agreed with the operator.
Existing tickets outside the list keep their exact base priority.

### What to write when submitting a job

| Required field | What the person reading the queue needs | Example |
| --- | --- | --- |
| `name` | An action and subject, up to 64 characters. Distinguish similar runs. | Check invoice totals |
| `description` | Explain why this job matters and what it should produce in one to five sentences. | Compare invoice totals with the monthly report. List any mismatches before export. |
| `estimate` | Positive whole seconds of execution for one attempt, excluding queue wait. | `90` |

Keep the command, paths, branch, dispatch, type and profile in their own fields.
These texts appear on shared cards and in history. Keep credentials and private
details out of them. The service returns the name as `display_name`. It never
infers a duration or changes the scheduling policy from either text.

## Respond to a runtime alert

Supply your best estimate in seconds. Use `--uncertainty 30%` when the spread
scales with workload, or `--uncertainty 40s` for a known fixed delay. In MCP
use `"uncertainty":"30%"` with `queue_submit` or a compatible provider's
`queue_prepare_job`. Omit this optional field to use the machine default.
Compare earlier successful attempts with the same profile when choosing a
margin. Keep queue wait and retries separate. Use the center for the planned
duration. An estimate of 120 s ± 30% gives an interval of 84–156 seconds.

The execution host records an alert when the current attempt exceeds the upper
bound. With [Orca delivery configured](SERVICE.md#runtime-alerts), check
`runtime_notice` to see whether the Run coordinator was reached. A local
notice or a retry needs follow-up. If the estimate is missing, reminders start after ten
minutes by default and repeat at the interval configured on that machine.
These alerts never terminate work.

1. **Coordinator.** Check the machine, ticket, dispatch, attempt and last
   progress. Ask the worker immediately for a revised total and whether the
   attempt still needs its reservation. An unanswered message alone does not
   establish that the job is abandoned. Check the dispatch, current ticket
   and process before deciding whether to stop it. A retry or manual review
   can explain the delay.
2. **Worker.** Reply immediately, even while investigating. If the work is
   still needed, update the queue and give the coordinator the new total and
   reason. For example, after 90 seconds of execution with 30 seconds remaining,
   set **120** seconds using `omq --client alice set-estimate 44 120` or the
   compatible wrapper `bash "$QUEUE_SCRIPT" estimate 44 120` on the execution host.
   Include `--uncertainty 30%` on this edit to set the upper limit to 156 seconds.
   Omitting the option preserves the previous choice. Use `--uncertainty default`
   to restore the host setting.
3. **Coordinator.** If the verified job is abandoned, cancel that ticket with
   an explicit reason, e.g. `omq --client orchestrator cancel 44 --reason "Worker exited and result is obsolete"`.
   With a compatible wrapper, use `bash "$QUEUE_SCRIPT" kill 44 --reason "Worker exited and result is obsolete"`.
   Confirm the terminal state. If the response is lost, read it back before
   retrying. Never stop a process by a PID from an old snapshot.

**Before sending `worker_done`**, list your tickets on every host you used.
Withdraw your own queued work and cancel unnecessary active jobs using the
same ticket commands with your own credentials and a reason. Check that the
reservations are gone. Hand off any intentional long-running work explicitly,
including the owner, machine, ticket, estimate and next check. Report any
unconfirmed cleanup to the coordinator.

## Standalone service

The [operator](SERVICE.md#delegate-execution-to-a-worker) provisions a credential
on the execution host. Use the assigned identity for every call, including reads.
Use one service and one MCP endpoint per machine. A client's `omq mcp` process
forwards requests to the running daemon. Only that daemon grants resources.

1. Read `queue_snapshot`. Check the machine, instance, mode, budget, project and
   available recipes. Use `queue_estimate` with the project, type, resource
   request, size and profile to find comparable successful first attempts.
   The median and range are evidence. Adjust for meaningful differences, explain
   uncertainty and keep the original duration separate from waiting.
2. Submit the approved recipe with `queue_submit`. Include `machine`, `instance`,
   `project`, `recipe`, `key`, `name`, `description`, `priority` and `estimate` in seconds.
   Declare real prerequisites in `depends`. Submit all independent jobs up front.
   Reuse a key only for an identical request by the same principal on that host.
   Read the ticket before retrying anything with external effects.
3. Use `queue_forecast` to quote completion time, first ordinary start,
   exclusive work and missing durations. The CLI equivalent is `omq forecast`.
   An authenticated HTTP client can read `GET /v1/forecast`. Name the host and
   any uncertainty. A forecast is conditional on the current workload.
4. Report measured progress with `queue_progress` for the active attempt.
   Use `queue_set_estimate` for a new **total** runtime. Agents cannot clear it.
   Read `tools/list` for
   the exact fields available to your principal. Each edit uses a fresh ticket
   revision, machine and service instance. A designated orchestrator can send
   `queue_set_mode` with the host's `machine`, `instance`, settings `revision`,
   `previous` mode and requested `mode`. Verify every machine separately.
5. For a human review, ask the question in your conversation. The panel links
   the human back to you. After an actual affirmative answer, acknowledge the
   matching question revision. Otherwise keep the request pending or cancel.
   Never interpret elapsed time or a missing client as consent.

A trusted local agent with `--local-exec` can also delegate a command to the
service. Replace the client and ticket below with the assigned values. The
second command assumes an operator has enabled direct execution for this agent.

```sh
omq --client alice estimate --profile checks --cores 2 --mem 1
omq --client alice run --detach --key checks-1 --profile checks --name "Check input data" \
  --description "Check the input records before import. Report invalid fields." \
  --priority 1 --cores 2 --mem 1 --estimate 90 -- python -m unittest
omq --client alice job 44
omq --client alice progress 44 2 6 --generation 1 --stage "Files checked"
omq --client alice set-estimate 44 120
omq --client alice logs 44 --follow
omq --client alice wait 44
```

Progress requires evidence from that running attempt. Only send the two edits
above if warranted. Submit an input-driven program with `--interactive` and
return with `omq --client alice attach 44`. A closed viewer never cancels work.
After a failure inspect the final record and attempts. An unconfirmed result
requires investigation before another run. See [recovery](SERVICE.md#failure-and-recovery).

## Existing HTTP providers

The remaining examples apply to projects that still use their own submission
wrapper and provider contract. A provider with an independent service owns
its own estimates and progress. Do not mix in session-only annotations.

### Before submitting

The host can serve a single MCP endpoint. Check the tools offered by the approved
`machine_queue` integration. Use `queue_snapshot` to inspect available capacity,
active mode, existing tickets and waiting requests. Use `queue_history` to compare
completed work. Do not start a second server. The available tools depend on the
provider. Use the project's submission command while it owns job execution.

If `queue_prepare_job` appears in `tools/list`, give it `name`, `description`
and `estimate`. It validates the fields without issuing a ticket. Pass its
returned arguments as separate values before the wrapper's technical label.
Never interpret job text as shell code.

When `queue_history` offers filters, try
`{"project_id":"render","class":"preview","profile":"medium-4cpu","limit":8}`.
Read the names and outcomes. Compare the original estimate, its revision, the
actual duration, attempts and reservations of comparable successful runs. If a
run took longer because of retries, account for that separately. Consider known
differences such as a cold cache or twice the input size. Give a rounded estimate
and a short reason when the evidence is weak. Keep wait time out of the estimate.
An earlier median is evidence for your judgment, never a required answer.

Ask the development plugin for evidence before choosing a duration. The example
uses the local host. Add `machine` for the ID returned by `queue.read` on a paired host.

```sh
orca plugin dev request local.machine-queue queue.suggest \
  --data '{"project_id":"render","class":"preview","profile":"medium-4cpu"}' --json
```

The plugin matches machine, project, type and profile exactly. It returns a median
in seconds, minimum, maximum, sample count and source from up to nine recent samples.
At least three are required. `completed` uses only successful single attempts.
`observed` is a weaker legacy inference from close consecutive polls. A ticket's
disappearance cannot establish its outcome. A null result means insufficient evidence.
If the workload or resource allocation changes materially, choose another profile.
Treat a wide range as a reason to describe the uncertainty.

### Report a finish time

Read `forecast` from the host's `queue_snapshot` or `GET /api/snapshot`. The HTTP
adapter also serves `GET /api/forecast` and the current shell adapter accepts
`bash "$QUEUE_SCRIPT" forecast`. Use the same host and `sampled_at` as the panel.
Report `forecast_seconds` left and the local clock time of `forecast_end` (Unix
seconds). Jobs can overlap. Adding all estimates will overstate the wait.
`first_shared_in_seconds` is the delay until the next pending shared job.
`measurement_seconds` includes only the known remaining time of exclusive
measurements, a subset of `exclusive_seconds`.

Name tickets in `unknown_measurements`, `missing_estimates` and `overdue`. A
`null` end is unknown or the queue is empty (`forecast_seconds` is zero).
If supplied, `relative_seconds` starts **after** the tickets in `relative_after`
finish. Never promise that interval starting now. An older host without this
forecast cannot supply a matching ETA.

### Scheduling authority

The operator or designated orchestrator chooses a mode on one host or applies it to the currently listed
machines. Verify acknowledgments on every target. Each machine makes its own
admission decisions. Balanced (`priority`, the default) adds credit for waiting.
Strict priority (`strict`) uses the base value alone. Higher numbers go first
and earlier tickets win ties. Use strict priority only when the operator accepts
that less urgent jobs may wait indefinitely. Check that `status.scheduling_modes`
includes `strict` on every target before selecting it. Never send
`effective_priority` back as a new base priority. `shortest` prefers
brief estimates and protects long and unknown jobs as they age. `throughput`
looks for jobs fitting the spare CPU, RAM and GPU capacity. All modes preserve
the provider's human, child, resource and isolation rules. Submit dependencies
in their actual order. Never shorten a prediction or increase a priority to jump
the queue. Ask the coordinator before changing shared scheduling policy.

As the designated orchestrator, check `queue_snapshot` on each selected
machine first. If `queue_set_mode` is available, send a separate conditional
request to each host's approved MCP endpoint. For example, to switch a host
currently reporting `priority`, supply the following arguments.

```json
{"actor":"orchestrator","previous":"priority","mode":"shortest"}
```

The actor is an audit label. It cannot authenticate a caller. Respect the
operator's delegation and report each host's outcome. If another caller changed
the mode or the response is uncertain, read again before deciding whether to
retry. Never apply stale changes on reconnect. A wrapper with matching support
can also use `bash "$QUEUE_SCRIPT" mode shortest priority` on the target host.
Leave the user's CPU and RAM allowance unchanged. Check `status.queue_cores`
and `status.ram_floor_gb` before requesting capacity.

### At registration

A dispatched Orca worker already receives its `ctx_…` ID in the task preamble. An
environment ID, task ID, terminal handle and login name are different identifiers.
Prefer explicit provider fields. For example, an adapter accepting the following
flags can capture a worker assignment before it starts waiting. Use the project
command and declared type from the project's own instructions.

```sh
bash "$QUEUE_SCRIPT" run --type render/preview --profile medium-4cpu \
  --name "Render a medium preview" --description "Check the new lighting. Save a frame for review." \
  --cores 4 --priority 1 --dispatch "$DISPATCH_ID" --estimate 180 --uncertainty 40s "Preview" -- ./preview
```

For legacy wrappers use a trailing annotation only if the provider preserves labels. For example,
use `Asset check [omq:ctx_0123456789ab:180]` as the normal project's label. The optional
`[game]` suffix added by a provider is preserved. The underlying service and its web
page still see the full label. Omit secrets and absolute user paths.

The panel strips the annotation, looks up the dispatch among that machine's current
workers, and displays the named workspace with a reported-by label. A stale or conflicting
claim displays its dispatch ID only. The annotation is a claim for display and never
authorizes a write. Without it, the panel uses unique path evidence. If several workers
share a checkout, the panel shows that ambiguity. A job that has no path or annotation
cannot reliably be linked while waiting.

### During execution

For a queue that reports `status.mode`, change the shared estimate on the job card
or through the provider's authorized CLI. With the example adapter, use
`bash "$QUEUE_SCRIPT" estimate 14 240` to replace ticket 14's total runtime estimate
with four minutes. Include the current attempt's elapsed execution time. Exclude
waiting time. Review a job's attempt number and interference before increasing it.
Shared estimates can change admission order. The plugin refuses session overrides
on these queues.

If the viewing development plugin is reachable on the same runtime, send hints with
the following commands. Replace ticket, PID and stage with real values. The PID belongs
to the queue entry. A foreground workload process may have a different PID.

```sh
orca plugin dev request local.machine-queue queue.progress \
  --data '{"ticket":14,"pid":1712,"dispatchId":"ctx_0123456789ab"}' --json
orca plugin dev request local.machine-queue queue.progress \
  --data '{"ticket":14,"pid":1712,"progress":{"done":4,"total":12,"stage":"Compile"}}' --json
```

For a legacy queue, add `"estimate_seconds":180` to a report while waiting or running.
To link an existing waiting
job, include the live dispatch ID and the PID from that host's ticket. The target
must still appear in the host's Orca worker list and match the job's known worktree.
A dispatch hint only lives in this plugin process. An annotated label survives
plugin reloads. Progress requires a running job.
A `null` estimate removes the manual override. These calls update temporary plugin
memory only. Inspect both `ok` and `result.result.ok`. Never rerun the workload because
a progress report failed. Stage 1 has no lease or heartbeat.

The plugin interprets a missing `machine` as local to the receiving runtime. For a
remote queue displayed here, the coordinator can get the exact machine ID and ticket
from `queue.read` and include `"machine":"<paired-environment-id>"` alongside the ticket.
Use that ID even when two hosts have the same ticket number. If the plugin is also
approved on a paired host, reports made on its own runtime reach the viewer through
the peer bridge. A label annotation also travels through the local service relay. Otherwise a
coordinator with access to the viewing plugin must relay progress. Never expose a
private plugin RPC or the unauthenticated provider to the public internet.

```sh
orca plugin dev request local.machine-queue queue.read --data '{}' --json
```

Use stable total units for the same stage. Supply an updated estimate when the scope
changes. A ratio derived from completed work is a projection. The service's sample
time and observed CPU usage are measurements. The panel labels these separately.

### Waiting for a person

For a decision that needs no resources, ask in your own Orca conversation. State what
depends on the answer. When available, use `queue_request_review` on your host
to add a reminder to **Needs you** with a stable `id`, your current `dispatchId`,
`requester` (the name visible in Orca), `question` and `impact`. Reuse the ID only
for an identical request. Create a fresh request when the affected revision changes.
Without a dispatch, keep the question in your conversation and skip the reminder.

Use `omq run --manual` or `queue_submit` with `manual: true` only when you
actually invite a person to act in a running job. Give the job a concise name,
a description and its dispatch. The service reserves the machine exclusively.
The panel marks planned participation and adds the test to **Needs you** on start.
Keep the worker conversation open to confirm the result and close the test.

Ask for the whole machine outside these cases only with a reason:
`--exclusive-reason "Why"` or `exclusive_reason` in `queue_submit`. Submit a single
short step, such as a configure run, one compiler call or a few tests, with
`--light` or `light: true`. It starts at once without a reservation at the lowest
CPU priority. See [light work](SERVICE.md#light-work).

For an automated replay with a visible window, use `--window` or `window: true`.
For a hands-on test with a visible window, specify both options. A type's
`human_prompt` supplies the wording of an explicit invitation. A window,
type name or command label alone never requests attention.
Never infer approval from a missing process or dismiss another worker's request.

Wait for an explicit human answer in that conversation. After a response or withdrawal,
call `queue_close_review` with the same `id` and `dispatchId`. A retried close is safe.
`queue_review_status` returns `closed_at` or `null`. A closed or missing reminder, a
navigation event and a lost response never constitute consent. Follow the project's
approval channel for sensitive or irreversible work.

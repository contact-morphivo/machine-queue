# Machine Queue architecture

## Glossary

| Term | Meaning |
| --- | --- |
| Machine | One execution host with its own queue. A ticket only identifies a job within that host. |
| Scheduling mode | The host's current preference for balanced or strict priority, short runtimes or filling spare resources. |
| Balanced | The default scheduling mode (`priority`). The host adds a bonus for time spent waiting to the base priority. Higher scores go first when jobs compete for the same resources. |
| Strict priority | An optional scheduling mode (`strict`). The higher base number wins without any waiting bonus. Lower priorities can wait indefinitely. Both priority modes break ties by earlier ticket and preserve mandatory constraints. |
| Effective priority | The score the host reports for a waiting job at the time of the snapshot. Its waiting bonus never changes the editable base value. |
| Apply to all | One confirmed, conditional mode change for each machine visible at confirmation. Each machine reports its own outcome. |
| Project | A stable identifier shared by checkouts of a project, independent of a machine or workspace name. |
| Job type | A project-local identifier and optional localized label. The source resolves the required resources. |
| Workload profile | A project-defined key describing comparable work, including size or resource class where relevant. |
| Display name | The submitter's short action and subject, supplied as `name` and returned as `display_name`. |
| Job description | One to five plain-language sentences about the purpose and expected outcome, supplied as `description`. Both texts are for people and have no effect on execution or scheduling. |
| Time variance | Actual runtime less the original estimate. A positive duration means extra time. Queue time is excluded. |
| Estimate interval | The submitted duration plus or minus a margin, with a lower limit of zero. An explicit percent or duration overrides the host default for this attempt. |
| Interval accuracy | The share of successful jobs whose final attempt fell inside the original recorded interval, including both endpoints. Jobs without that evidence are excluded. |
| Relative forecast | An estimate measured from the end of a named blocker when its finish time is unknown. |
| Headroom | A per-machine allowance of logical CPU capacity and RAM left outside the budget for new reservations. |
| Release gap | While an exclusive ticket waits for the machine to empty, the time until the latest expected end of running work. A shared job may start in it if its estimate plus margin ends strictly inside. |
| Work block | A machine-wide turn in which waiting exclusive or shared work goes first. Its per-machine length in minutes bounds the turn only while the other kind waits. |
| Warning | A condition worth checking, such as a long wait reported by the provider. A ticket waiting normally has no warning. |
| Error | An explicit blocker such as a cycle, a missing process or a dependency on a dead process. |
| History | Per-host records of finished jobs, actual outcomes, original and revised estimates and attempt counts. |
| Session history | Last observations of previously running jobs that a host no longer lists. These carry no outcome or inferred exit time. |
| Desktop notification | One Orca alert for a ticket or independent decision that needs a person now. A planned step is silent. |
| Run label | An optional short caption supplied by the program for its manual window. It conveys context, never a command or an Orca identity. |
| Human review | A question answered in the worker's conversation. The reminder itself holds no resources. |
| Planned human step | A queued or starting job whose submitter explicitly requested human participation with `manual: true`. It becomes actionable on start. A separate open review linked to its ticket can already need a reply. |
| Manual test | A running job that explicitly invites someone to act. The standalone service reserves the whole machine until it ends. |
| End manual job | An explicit operator request to cancel a running manual test and its descendants. It makes no decision about the test result or any review. |
| Preemption | Pausing or restarting a running job under a host policy that permits both the requester and the affected job. Disabled by default. |
| Observation | A running duration estimated from consecutive samples. Disappearance alone cannot prove success. |
| Machine policy | Host-owned limits, priority rights, admission order and privileges shared by all projects. |
| MCP | Model Context Protocol, an agent interface served by the same queue process through Streamable HTTP. |
| Submission | Requested work identified by a unique client key. The host owns the job from durable acceptance to a recorded outcome. |
| Environment | A paired Orca runtime with an opaque ID and one or more endpoints. |
| Worktree | A checked-out working directory identified by its host and full path. |
| Worker | An Orca agent with a live supervised assignment. A worker can own several tickets. |
| Dispatch | The Orca assignment linking a worker to a task and worktree. A retained terminal can still belong to a live dispatch. |
| Job annotation | An optional `[omq:ctx_0123456789ab:180]` suffix reporting a dispatch ID and estimated seconds. The seconds can be omitted. |
| Plugin worker | The Node process Orca starts on the host where the plugin is approved. |
| Queue source | An adapter returning machine snapshots and applying conditional edits on the selected host. |
| Snapshot | A provider's observation of status, running and waiting jobs, dependencies and problems at one sample time. |
| Ticket | A provider-assigned job number. A pending edit also captures the PID, start time and previous priority. |
| Selected ticket | The one open job on a machine, identified by ticket and process. Its graph node and details share this selection. |
| Reservation | CPU cores, memory, GPU slots and exclusive access requested by a job. |
| Access mode | A job requests shared or exclusive use of the machine. An absent value means the source did not report the mode. Job category and forecast group do not determine it. |
| Exclusive reason | One printable line explaining why a job explicitly asks for exclusive access. Measurements, manual jobs and types that are exclusive by configuration need none. |
| Light work | A short one-process job that starts at once at the lowest CPU priority and reserves nothing, so it never waits and nobody waits for it. Past its time limit it becomes ordinary work with its reservation. |
| Overlap | The tickets of light work and of the exclusive or manual jobs it ran beside, recorded on both records. |
| Lost letters | A question mark inside a word or a replacement character in submitted text, the trace of a lossy text encoding. The service refuses such text with guidance. |
| CPU sample | Average CPU time over a sampling interval, as a percentage of all logical processors. |
| Sidebar workspace | The desktop Orca workspace ID and display name for a path on a specific machine. |
| Workspace window | An existing Orca desktop window that owns and displays one specific workspace on a named host. Its window key comes from the desktop. |
| Workspace lookup | A fallback showing a paired workspace's exact name and host when the desktop has no direct route. A name is a search term, never permission to switch. |
| Paired sidebar row | An existing worktree on a paired machine shown with a machine badge on the viewing desktop. |
| Logical edge | A required dependency, such as a job waiting for a prerequisite or a parent waiting for its child. |
| Order edge | A wait due to current queue ordering or resource availability. |
| Problem | A provider-reported cycle, dead process, wait on a dead process or long wait. |
| Priority level | A user-visible name mapped to a signed priority sent to the provider. |
| Unlisted priority | A ticket's exact base priority when it has no name in the desktop's current list. It can come from another client or a previous configuration. |
| Last known state | An observation retained during an outage for display only. |
| Locale | The Orca frame's language tag, optionally overridden for this plugin. |
| Progress report | A running job's completed and total units of work and an optional stage name. |
| Estimate | Expected total run time in seconds, excluding time in the waiting list. |
| Runtime alert | A request for a new estimate after the upper endpoint of a running attempt, or at a host-defined interval when its estimate is missing. |
| Reminder interval | One interval in minutes for missing-estimate alerts across queues. Each service runs its own timer. |
| Alert delivery | Recording a notice in the local event stream and, when enabled, asking Orca to wake the owning Run. A notice cannot revoke a lease. |
| Timeline | Observed time and a projection based on the snapshot's current dependencies. |
| Projected group | Pending jobs that the optional project policy admits together on an otherwise idle machine. This is a forecast only. |
| Lease | A resource grant maintained by a service-owned runner. Losing the observer cannot release it. |
| Daemon | The per-machine owner of queue state, scheduling and durable job supervision. |
| Admission | A decision to grant a compatible set of resources, or an explanation of the wait. |
| Foreground job | A service-owned job whose client follows the log and waits for the exit status. |
| Held read | A job or log read that the daemon keeps open until the job's version or log moves past the client's cursor, or a bounded hold ends. It replaces polling by waiting clients. |
| Detached job | The same service-owned job after the client returns with its identifier. |
| Attempt | One execution of a job. A rejected measurement can trigger another attempt. |
| Untracked build | A compiler or build tool the provider reports outside a registered build. The host can reject an affected measurement. |
| Generation | A monotonically increasing lease version that invalidates late messages from previous owners. |
| Heartbeat | A renewal message for a single live lease generation. |
| Project policy | Optional, explicitly trusted checks for conditions outside the generic resource model. |
| Queue policy | The project's decision to require or offer queue use for a particular kind of work. |
| Source descriptor | A trusted JSON file selecting the provider, its files and optional environment overrides. |
| Quality ratchet | A versioned set of thresholds that tightens when measurements improve. |
| Machine identity | Stable identifier of a private queue database. |
| Instance | Fresh identifier for one daemon lifetime. Mutations from an obsolete instance must fail. |
| Recipe | An operator-approved argument vector and working directory exposed to a project by name. |
| Supervisor | A daemon-owned process which owns one command tree, renews its grant and records its outcome. |
| Receipt | Private proof of a supervisor's completion when its HTTP acknowledgement is lost. |
| Fence | Revocation of the current generation. Its resources remain reserved until process reconciliation. |
| Reconciliation | Confirming process identity and exit after an interrupted launch or lost heartbeat. |
| Drain | Refusing new submissions while allowing previously accepted work to finish. |
| Principal | A local credential's identity, role and project scope. Dispatch metadata is separate. |
| Verifier | The SHA-256 hex of a token, the only form the daemon stores. It keys the proofs of that principal or lease. |
| Challenge | A single-use, 30-second random value from `GET /v1/challenge` that one proof spends. |
| Proof | An HMAC of the verifier over the challenge, a client nonce, the principal, the method and the target. The reply proves the verifier back, so neither side sends a credential to a listener that took the port. |
| Parent proof | A nested submission's HMAC of its inherited parent handle's digest over the same exchange and the parent ticket and generation. The handle never travels. |
| Agent identity | A machine-issued principal bound to a project and optionally an Orca dispatch, session and worktree. It delegates execution within the service account. |
| Interactive attachment | A temporary, single-writer input channel from an authorized observer to a running attempt. It never grants or renews resources. |
| Console | A supervisor-owned pseudo-terminal on POSIX or redirected input and output on Windows. The observer may leave and reconnect. |
| Process containment | The OS session on POSIX and a Windows Job Object on Windows that retain a supervised attempt's descendants. |
| Preemption by restart | Stopping only a job opted into safe restart and admitting its replacement after its tree exits. |
| Panel preferences | Private per-installation display and connection options, distinct from host scheduling policy. |
| Completion window | The interval ending at the service sample time, with one recorded outcome per ticket. |
| Estimate deviation | The absolute difference between runtime and original estimate as a fraction of that estimate. |
| Session observation | An entry last seen by this plugin. Its elapsed duration is a lower bound and its outcome is unknown. |
| Demo replay | A sequence of verified snapshots from two disposable queues. Scripted MCP agents share a virtual clock. A local HTML file lets people inspect each step in the same sidebar renderer. |

## Executable walkthrough

```mermaid
flowchart LR
  Actors[Scripted agents] -->|MCP over loopback| Hosts[Two isolated queue services]
  Hosts --> Stores[Private temporary SQLite stores]
  Hosts --> Jobs[Simulated supervisors and clock]
  Hosts -->|Panel credentials| Worker[Plugin worker in a test host]
  Worker --> Check[Verify snapshots and panel actions]
  Check --> Replay[Offline demo replay]
  Replay --> Panel[Production sidebar renderer]
```

The test controls elapsed time and the work reported by each supervisor.
The existing service chooses which jobs start, computes their forecasts and
records their outcomes. Only the test can advance the machines. The replay has
no queue credentials or route to a live machine.

## Independent service

```mermaid
flowchart LR
  CLI[omq observer] --> HTTP[Loopback transport]
  Agent[Approved agent] --> MCP[Machine MCP]
  Panel[Authenticated panel adapter] --> HTTP
  MCP --> Commands[Authenticated commands]
  HTTP --> Commands
  CLI -->|attach, input, detach| Console[Volatile input channel]
  Console -->|current generation| Runner
  Commands --> Policy[Host and project policy]
  Commands --> Scheduler[Single writer]
  Scheduler --> Store[(SQLite WAL)]
  Store -->|live attempts and reminder policy| Alerts[Runtime alerts]
  Alerts -->|delivery result| Store
  Alerts -->|optional escalation| Coordinator[Orca Run coordinator]
  Coordinator -->|request a revised estimate| Agent
  Store --> Stats[Completion statistics]
  Stats --> HTTP
  Panel --> Prefs[Local panel preferences]
  Scheduler --> Decide[Shared admission and forecast]
  Scheduler --> Runner[Per-attempt supervisor]
  Runner -->|renew, finish| Scheduler
  Runner --> Process[Command tree]
  Runner --> Logs[Local artifacts]
```

The `omq` package owns execution and storage independently of the plugin. The
plugin consumes the same snapshot as the CLI. The host resolves every named
type and recipe before admitting work. A separate supervisor keeps the job alive
when the client or editor exits. Database transitions release capacity only after
the process tree has exited. The legacy adapter stays available during migration.

One scheduler thread makes every decision, apart from the thread that accepts
clients. It looks at the processes of all running attempts without holding the
store, then settles and grants in one short transaction. An attempt that started
during the look needs a new one, so its own command never counts as a competing
process. The last of three looks holds the store. Clients that read the queue
together share one computed view until an event, a new sample or a new second
replaces it.

The host retains a CPU percentage and a RAM floor before admitting ordinary
jobs. The operating system's available-memory sample already reflects some
active reservations. Only verified unique resident pages of root process trees
can offset the corresponding request, rounded down to whole GiB and capped at
that request. Inaccessible or shared pages get no credit. Admission and forecast
both subtract each full root reservation from this adjusted capacity. The raw
free-memory measurement stays unchanged on the panel. Light work reserves
nothing, so its pages earn no credit and its request is subtracted only after it
turns into ordinary work. Admission grants waiting light work before ranking
anything else (`admission.plan`). `light.py` owns its limits, the refusal
reasons, the return of a deferred ticket once a light slot frees, the switch to
ordinary work, its memory limit and the overlap notes. `transitions.oversized`
stops light work at that limit.

The store queries terminal records by completion time for `status.activity`.
Its rolling day covers all tickets that finished in the window, independently
of the result page or log-retention limit. Each hourly bucket counts successful
tickets once. Accuracy uses original estimates of those successes, including
the cost of retries. The separate `history.suggest` evidence set excludes
retries, nested work and contaminated attempts. A legacy session observation
can prove a minimum runtime but cannot prove success or enter these statistics.

Priority choices, long-wait warnings, reminder preferences and legacy port
overrides share one `queuePreferences` object via `settings:own`. Older installations
fall back to the previous individual settings until first save. The desktop
manifest also exposes the language and human notification switch. The paired
build omits notifications. The worker reads settings again after a change.
Machine mode, headroom and job edits have separate versioned service requests.
No execution credential enters the frame.

## Orca plugin and provider adapters

```mermaid
flowchart TD
  Panel[HTML panel and SVG graph] <-->|typed bridge| Worker[Orca plugin worker]
  Palette[Palette and status bar] <--> Worker
  Worker -->|fresh requests on all machines| Notices[Desktop notifications]
  Notices -->|opaque identifiers| Seen[Private plugin storage]
  Notices -->|notifications.show| Sidebar
  Task[Agent] -->|progress and suggestions| Worker
  Worker --> Hints[Observations per machine, project, type and workload profile]
  Task -->|Streamable HTTP /mcp| Local
  Worker -->|one conditional edit per machine| Source
  Panel --> Timeline[Timeline projection]
  Panel --> History[Machine history]
  Panel --> Review[Requests and manual tests on all machines]
  Review -->|show ticket| Manual[Expanded manual job]
  Manual -->|confirmed single-ticket stop| Worker
  Worker -->|workspace.list and workspace.open| Sidebar[Orca desktop]
  Worker -->|match on host, ID and path| Navigation[Workspace matching]
  Navigation -->|window list and window focus| Sidebar
  Navigation -->|native target, workspace window or workspace lookup| Panel
  Worker -->|QueueSource| Source[Machine queues]
  Source --> Metrics[Local CPU counters and process table]
  Source -->|optional dry run| Policy[Project admission module]
  Policy --> Timeline
  Source --> Discovery[Orca CLI]
  Discovery --> Hosts[Paired environments and worktrees]
  Discovery --> Dispatch[Live dispatches]
  Source --> Local[Local queue service with HTTP and optional MCP]
  Source -->|approved development plugin| Peer[Paired worker]
  Peer --> PeerLocal[Peer loopback HTTP]
  Local -->|relay over mutual TLS| HTTP[Peer service]
  Local --> Supervisor[Optional local service]
```

- `configure.mjs` binds a trusted project descriptor to a development copy in a private folder
  outside every checkout, so agents editing the repository never change the code Orca runs.
  The product has no installation dependency on a project's repository layout.
- `notifications.ts` observes fresh **Needs you** items across all connected machines.
  The desktop reserves each machine and ticket pair (or standalone review ID) before
  sending its title and optional `run_label` through the host. An interrupted delivery
  can lose a notification. Retrying an uncertain delivery would risk duplicate alerts.
  Only opaque identifiers for current and recent requests enter private storage.
  Remote workers never need a second desktop grant.
- `protocol.ts` defines the view model and `QueueSource`. Implement that boundary for a new
  provider and select it in `worker.ts`. Preserve the source's ordering and diagnostics.
- `orca.ts` discovers paired runtimes, resolves the preferred endpoint, lists worktrees and
  retrieves active and retained assignments on each runtime. Match a job's path or unique
  basename and compatible branch within that host. Show shared worktrees explicitly.
  The service may omit a path. Missing or ambiguous evidence cannot establish ownership.
  `assignments.ts` decodes an explicit dispatch annotation on a job and uses it in both
  directions. Only a live dispatch on that machine with compatible path evidence is linked.
  `focus.ts` resolves a unique desktop workspace and checks it again immediately before opening.
  `navigation.ts` separates native desktop IDs from paired rows.
  A matching ID, host and path must be unique in the fresh desktop list. When
  the desktop omits a paired workspace, `windows.ts` looks for a dedicated
  desktop window. Both its ownership and active view must match the paired host
  and workspace key. Before focusing it, the worker checks the same window and
  the paired worktree listing again. The frame cannot choose a window key.
  For a paired row, a click checks the current desktop list and window ownership
  again. Without a verified target, the workspace lookup selects the name in a
  read-only field. Only a separate copy gesture can touch the clipboard. Never use
  coordinates, accessibility actions, typed input or a terminal switch as a fallback.
- `provider/source.ts` chooses the transport per machine. `http.ts` reads snapshots, `relay.ts`
  says why a reply cannot be believed or used, and `control.ts` checks the ticket, host mode or
  previous headroom at the destination before a single POST. All paths and writable fields come
  from the adapter. The source supplies all scheduling decisions. `service.ts` owns only the
  optional process it launched.
  Without the bridge the plugin never contacts a peer address. It reads and edits through
  its loopback service's `/api/peer/` relay, which proves a shared key to the configured peer
  over mutual TLS. Spoofed names or addresses then fail the handshake instead of feeding data.
  The relay reaches one machine, so only the paired runtime at that peer's configured address
  shows its data, or one at an address where the service reports that it verified the peer's
  certificate. A changed address then never hides the peer. Without an Orca address that runtime must be the only one paired. A name taken
  from the operating system never identifies a machine: two Windows runtimes share it. Any other
  runtime that answered without the bridge shows "No queue on this machine". A runtime whose plugin
  list went unanswered keeps the bridge it had and reads as not responding, with its last state and
  its time. This computer opens first. Every computer names each machine the same way: "Mac" for
  macOS, otherwise the host name Orca reports. Saved environment labels differ per computer, so they
  serve only to tell apart two machines that report the same name.
  The relay budget allows a full host inspection. The paired bridge adds
  CLI transit time and may retry a failed read once inside a single total
  deadline. Never retry a write. A disconnected host retains its last snapshot.
- A provider with `status.mode` owns its forecasts, including intentionally unknown times.
  The panel cannot override that order with a local heuristic. A confirmed bulk edit captures
  machine IDs and current modes once. No global setting can conceal a failed host or become
  an instruction to a machine that connects later. Refresh after an ambiguous reply.
- Agents submit `name`, `description` and a positive `estimate` in seconds.
  The service stores `display_name` and `description` with the job. The panel
  treats them as text in active and past jobs. Older records can omit them.
- A job can supply `project_id`, `class`, `type_labels`, `profile` and `window`. Display
  labels and type IDs grant no priority or exclusive access. An unscoped legacy queue may
  still use its historical display translations. Keep project-provided metadata as text.
  `assignments.ts` distinguishes a future manual step from an open request.
  Only a true `manual` flag signals planned participation while a job waits for a
  slot or starts. The request becomes actionable on start. A localized `human_prompt`
  supplies its wording. A visible `window` alone never creates an invitation.
  A ticketed question from the same host takes precedence, including while
  the job is waiting. The inbox lists the question once. A standalone question
  stays in the inbox even if the worker has other jobs. Providers without an explicit
  flag have no implicit manual requests. Only the provider determines access.
- `panel/manual.ts` offers a confirmed stop only for live, provider-authorized
  manual work. The worker rechecks the target at the destination before a single
  conditional write. The service checks identity and manual participation in its
  write transaction. The PID is an identity check. The supervisor stops its own
  process tree and keeps the reservation until completion is verified. Decisions
  on a review still belong to the worker conversation.
- `queue.suggest` is an observation query. No suggestion becomes an input to admission
  until the submitting client or a human explicitly adopts it. The provider's stored
  estimate, a local hint and actual measured progress have different provenance.
- `messages.ts` translates plugin-owned text. The frame supplies the current language.
  `levels.ts` parses user-defined priority names. The read-only `queue.priorities`
  method returns these same choices to agents even when a queue is offline.
  The provider owns the ticket's exact base priority and any aging adjustment.
  The manifest owns language selection. The panel owns the structured preferences form.
  The local wait warning controls when a live waiting ticket gets an amber
  icon. The machine tab, ticket and status bar use the same display filter
  in `protocol.ts`. It compares the host's sample time with the ticket's
  waiting start and replaces only the provider's long-wait warnings for display.
  It leaves raw snapshots and other diagnostics intact.
  The worker reads an explicit shared interval from panel settings. On a
  fresh connection it compares the queue value and age of the last edit before
  making a conditional change with the observed revision. Each age uses one
  machine's clock to tolerate clock offsets. It attempts each update once
  per machine per worker lifetime and reports unconfirmed settings in the form.
  The queue service remains responsible for delivering alerts.
- `worker.ts` owns the bridge, polling and problem count. The panel only receives data
  for display. It cannot provide URLs, shell commands or credentials.
- `panel/panel.ts` binds stable rows and inline editors. `modes.ts` handles one host or a
  frozen list. `headroom.ts` sends both allowances for a single host together, and
  both work block lengths beside them.
  Both controls require matching provider support and a connected machine.
  `sections.ts` offers per-machine history and a single inbox across hosts.
  A valid server aggregate owns the full-day chart. For older sources, `activity.ts`
  summarizes only the returned outcomes in the same rolling interval. It labels
  that sample as partial and never combines it with an aggregate or observation.
  `progress.ts` keeps an in-memory list of former runners on older providers.
  Use the last observed running sample and omit absent JSON fields. Workspace
  navigation uses the existing status line so pending results cannot move the queue.
  `timeline.ts` owns one row per live ticket. Each row expands its own card.
  The provider projection orders the rows while the card shows the actual
  job's blockers. Unconfirmed processes remain outside the time scale.
  `details.ts` owns the selected ticket per host. Its graph node and expanded
  card stay in sync as the job starts. Replacing its process or removing it
  clears the selection. A linked title navigates without toggling the card.
  Selection anchors the clicked row or graph while the details change height.
  Moving a waiting row to the running group keeps the inline editor with it.
  `graph.ts` lays out server edges. A purple solid arrow shows a logical dependency.
  A gray dashed arrow indicates ordering. Both point from the waiter to its dependency.
  Only edges on server-reported closed paths are red. Hover and focus preview
  direct links without choosing a job. The full graph is opt-in per
  machine. A container query switches
  to the optional `display_name` when the node has room. A job label is the fallback.
  `timeline.ts` places the viewing user's local time of day at the start of each active
  interval and advances its cursor from the sampled host clock. A later forecast
  with `relative_after` uses the host's `relative_start_seconds` and `relative_end_seconds`
  until the blockers finish. It cannot provide an absolute ETA. Refreshes never
  substitute a local estimate for host-owned admission. History compares actual
  duration against `initial_seconds` even if the latest estimate changed.

- `progress.ts` accepts optional, temporary `queue.progress` reports on the approved runtime.
  Reports are keyed by machine, ticket and process. They disappear with the job. No report
  writes to the queue. A ticket's estimate survives the transition from waiting to running.
- `clock.ts` computes elapsed time from two server timestamps and interpolates with a local
  monotonic clock. `protocol.ts` keeps the last snapshot for display. A failed read blocks
  edits immediately. Warnings require consecutive failures on the same host.
- For a legacy source only, `provider/order.ts` passes bounded, anonymous request fields to `waves.py` in a local
  child. The trusted project module makes every admission decision. No job commands, labels,
  URLs or paths from a queue select executable code. Projected groups assume a free machine
  after the current work, the sampled priority ages and available logical CPU capacity.
  The service omits scheduler overrides, future free memory and GPU limits. New arrivals,
  priority changes, aging and early resource release can move a start. External waits,
  nested calls, cycles, pauses and incomplete projections fall back to the real graph.
- `panel/groups.ts` creates a separate projected graph and timeline order without rewriting
  actual job dependencies. Host-provided starts link only to finishes at the same timestamp.
  When capacity frees up early, other jobs in the previous group can still be active.
  `forecast.ts` uses declared durations, reported work or observations on the
  same machine, project, type and profile. The fallback draws in provider
  order, allowing independent jobs to overlap between exclusive intervals. Missing or exceeded
  estimates suppress the overall duration. `timeline.ts` distinguishes observed and projected
  intervals. Projection data is display-only and cannot enter a priority request.

## Optional provider fields

The UI displays explicit modes only for a source publishing `status.mode`. In this case
the source supplies Unix seconds in `estimated_start`, `estimated_end` and
`status.first_shared_start`. `status.forecast_seconds`, `status.exclusive_seconds`,
`elapsed_seconds` and `estimate_seconds` are durations. Unknown values stay unknown.
A provider may include a list of projected ticket groups and report repeated attempts,
the affected processes and long exclusive batches. Only a source knows its retry policy.
The panel displays a provider's `build` label and uses its `exclusive` flag for
the access mode, including manual windows. When `retry_reason` is `outside_build`,
`competing_pids` identifies the untracked build processes. Legacy providers
can omit the reason for GPU contention.

`status.scheduling_modes` advertises supported values. Older services that
omit this list retain `priority`, `shortest` and `throughput`. The control and
the provider recheck support before applying `strict`. Keep the original
`priority` value for Balanced. Both priority modes may supply `priority_bonus`
and `effective_priority` together for a waiting job. The panel displays the
host's numbers and only edits the base value.

Complete projected groups take precedence over individual times. When groups
are absent, the timeline can order the known `estimated_start` values or the
known `relative_start_seconds` values for a single relative plan. Unknown
starts come last and ties remain stable. This display order creates no graph
edges and leaves the original snapshot intact.

`status.blocks` enables the work block editor, which sends `blocks` with the
observed `previous` pair to `/api/blocks`. `status.block` reports the current phase
and start, or `null`. A source without these fields shows that the setting needs an update.

`status.uncertainty_defaults` enables per-machine settings and conditional
duration and margin edits. The host resolves `uncertainty_seconds` from the
job override or host policy. The panel consumes the resolved interval and the
host's aggregate scenario times. Each provider owns its clock and history.
An older provider can continue accepting time edits without the new fields.
The independent service stores the initial margin with the submission in
SQLite and commits the attempt outcome and accuracy flags in one transaction.
See [the wire fields and examples](SERVICE.md#estimate-intervals).

The source can supply `snapshot.history` and `snapshot.reviews`, independently.
An absent field means the capability is unavailable. An empty array means no results.
Each pending question refers to the current host and a dispatch. `assignments.ts`
requires one matching live worker and a unique workspace path. `focus.ts` checks
the current reminder again before opening that workspace. An ambiguous reference
cannot navigate. No panel command can answer, grant permission or close a reminder.
The history collector prefers explicit successful records with exactly one attempt.
Old providers without history or modes can supply weaker timing observations. A failed
read never authorizes an edit. `queue.localControl` always refers to the receiving host.

The independent daemon and CLI have their own [operating guide](SERVICE.md).

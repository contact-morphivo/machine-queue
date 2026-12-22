# Machine Queue

**Who gets the machine when several AI agents share it?**

[**Try the interactive demo**](https://contact-morphivo.github.io/machine-queue/demo/) · Watch the 70-second film in [English](https://contact-morphivo.github.io/machine-queue/?lang=en) or [Polish](https://contact-morphivo.github.io/machine-queue/?lang=pl)

[Walkthrough](#a-morning-on-one-machine) · [Orca panel](#what-a-person-can-do) · [Agent workflow](#what-an-agent-can-do) · [Architecture](#how-the-parts-fit-together) · [Recovery](#what-happens-when-something-disappears) · [Get started](#get-started)

A performance measurement was supposed to take 18 minutes. It took 56.

For much of that time the only useful thing I could see was that the job was
still running. Had it hung? Had the workload tripled? Should I stop it? A second
process had used the GPU during the measurement. The result was unreliable, so
the job ran again. Then it happened a second time.

Three attempts told a very different story from one slow run. They also exposed
a coordination problem that gets worse as you add agents. Each agent can have
its own working copy, terminal and plan. They still share the same processor,
memory, graphics card and, sometimes, the computer I am using to read their work.

**Machine Queue gives each participating machine one place to decide what may
run, start it on behalf of the requester and record what happened.** The
standalone service described here is a working prototype. Its clients include
a terminal, an AI agent using the Model Context Protocol (MCP) and an optional
sidebar in Orca. It can serve several projects at once.

![Three requests on one workstation. The two shared jobs overlap. The exclusive measurement finishes four minutes later than planned.](docs/media/morning.svg)

## What goes wrong with a polite request to check first?

Two workers both see eight idle CPU threads. Each needs six. Both check before
starting. Both get a perfectly accurate answer. Together they ask for twelve.

Sampling the machine more often shortens the gap between checking and starting.
Two clients can still act on the same observation. The operation that needs to
be indivisible is deciding that a job fits **and recording its reservation**.
The second decision must account for the first reservation, even while the
first executable is still starting up.

A single first-in, first-out list introduces a different problem. A two-thread
test can safely run alongside a six-thread build. Serializing them wastes time.
A benchmark that needs quiet hardware may have to wait for both. The useful
question is *which jobs can safely share the machine right now?*

## A morning on one machine

Imagine a workstation with ten logical processors and 24 GiB of RAM. I leave
20% of the CPU budget and 4 GiB of RAM for work outside the queue. That gives
ordinary queued work eight threads and at most 20 GiB, subject to available
memory. Three workers send the following jobs in ticket order, at the same
priority. The queue is paused for submission and resumes at 09:00.

| Ticket | Project and task | Reservation | Estimated runtime |
| --- | --- | --- | ---: |
| 41 | Compiler project · build libraries | Shared, 6 threads, 12 GiB | 8 min |
| 42 | Data project · check a fixture | Shared, 2 threads, 3 GiB | 3 min |
| 43 | Rendering project · measure frame time | Exclusive, 1 GPU slot | 6 min |

At 09:03 the small test frees two threads. The benchmark still needs the build
to finish. If more two-thread tests arrive behind the benchmark, the scheduler
protects its turn. A test with a known estimate may still use the five minutes
until the build ends, but only if it finishes, with its margin, before then.
Keeping capacity idle for a few minutes can be the right decision. Otherwise a
constant stream of small tests could keep the GPU measurement waiting all morning.

The predicted finish is 09:14. Adding all three runtimes would give 09:17.
At 09:10, suppose the benchmark has completed 20 of 100 cases. Two of its six
estimated minutes have elapsed, yet only one fifth of its cases are done.
**Elapsed time, reported progress and predicted finish are three different
facts.** An agent can revise the estimate to ten minutes, moving the forecast
to 09:18. The original six-minute estimate remains available for comparison.

This example assumes the machine remains available and the estimates hold.
The queue accounts for declared reservations. It does not impose a CPU or RAM
limit on arbitrary programs. A command that requests two threads and spawns
twenty can still overload a host. Outside processes can also interfere. A
project can declare which processes invalidate a measurement and how many
attempts are safe.

## Replay a morning with four agents

[Open the recording in your browser](https://contact-morphivo.github.io/machine-queue/demo/).
To reproduce it locally, follow the [one-time setup](docs/TESTING.md#agent-demo),
run `npm run demo` and open `.quality/demo.html`. Press **Play** for the whole story or pick any of nine
steps. You can move between machines, expand a job and follow dependency arrows.
The file works offline in English and Polish.

Atlas runs the example above with fresh ticket numbers starting at 1. On a
second machine, Beacon, Mira needs a decision about a book cover. In step 2,
open **studio** under **Needs you** and choose blue. Then see how switching
Beacon to shortest first changes which job runs next. Atlas keeps its own policy.

![After the cover decision, two jobs depend on the preview on Beacon. The simulated agent list shows a build still running on Atlas.](docs/media/agent-demo.png)

The [system test](tests/demo/morning.integration.test.mjs) records the replay.
Four scripted agents call MCP on two temporary SQLite-backed services. The
queue decides who runs, forecasts the finish and restores a running job after
a service restart. The clock, device readings, work and Orca conversations are
simulated. The replay uses the plugin's panel and never contacts a live queue.

## What a person can do

The sidebar groups work by machine. The same ticket number on two hosts can
refer to different work. Pick the host first. These are captures of the panel
rendered with synthetic data from the example above. The left view is the
forecast at 09:02. Select a ticket number or its bar to see the job, its
current blockers and the worker who submitted it. The right view shows the
actual outcome at 09:20.
Open either image to read it at full size.

| Queue · two jobs running, one waiting | History · where the extra four minutes went |
| --- | --- |
| [<img src="docs/media/queue.png" width="410" alt="At 09:02 the timeline predicts 12 minutes left. Ticket 43 is waiting for two shared jobs before it can run alone.">](docs/media/queue.png) | [<img src="docs/media/history.png" width="410" alt="History in dark mode. Ticket 43 waited eight minutes and ran for ten. The original estimate was six minutes.">](docs/media/history.png) |

At 09:02 the central forecast still has 12 minutes left. Each shaded end shows
the margin for one job at its predicted start. The range below the chart also
accounts for earlier jobs finishing sooner or later. In this example the whole
queue could take another 9 minutes 12 seconds to 14 minutes 48 seconds.

In **History**, the benchmark finished at 09:18. Its card preserves both
estimates. The hourly bars above it count the rest of the machine's work too.

| Question | What the panel shows or lets you change |
| --- | --- |
| What is the machine doing? | Measured CPU load and free memory alongside running jobs and their requested reservations. |
| Why has my work stopped moving? | The active attempt, current blockers, dependencies, pending reviews and the last known state if the connection drops. |
| What will finish next? | A timeline of observed time and projected start and finish times. Missing estimates and overruns make parts of the forecast uncertain. |
| Can I change the order? | Edit a waiting priority, revise a runtime estimate, change scheduling mode or reserve CPU and RAM for other work. |
| What does +5 mean next to a ticket? | The assigned priority is 5. Higher numbers win. The default level is Normal (0). Hover over a ticket to see its base value and any waiting bonus reported by the host. A dash means the priority is unknown. |
| When should I see a warning for a job waiting to start? | **Panel settings → Long wait warnings** lets you change the 20-minute threshold or turn these icons off across all machines. |
| How often will missing estimates trigger reminders? | Set one interval for all queues under **Panel settings → Reminders**. Active warnings remain on job cards. |
| Can I give a range? | Set a percentage or a number of seconds beside the estimate. The shaded part of the timeline marks the range of possible finishes. Each machine has its own defaults. |
| Who needs me? | A review question and its worker context. Answer in the worker's conversation. The worker confirms the matching question revision. |
| What did we learn? | Recent outcomes, wait times, retries, throughput and estimate accuracy for the selected machine. |

<p align="center">
  <img src="docs/media/needs.png" width="436" alt="A manual preview requests permission to reserve the workstation. The link opens the requesting worker's conversation in Orca.">
</p>

A question awaiting approval can sit in the queue without claiming resources.
When an agent needs me to try a running application, it explicitly requests a
manual test with `--manual`. The queue reserves the machine until the test ends.
Any other request for the whole machine must say why, and the card shows the reason.
A single short step can run as light work. It starts at once at the lowest CPU
priority, reserves nothing and is still visible on the panel.
An automated replay can display a window without sending me a notification.
An agent going silent does not count as my approval.

When a provider loses contact, the last observation is read-only. Reconnecting
refreshes the machine identity and state. A stale edit cannot silently land on
a restarted service. Older providers may expose only part of this information.
If a job vanishes from an older feed, the panel can report when it was last
seen. Its exit status remains unknown.

## What an agent can do

An agent submits a short human-readable name, a project and job type, a resource
request, a priority, an estimate in seconds and a key identifying the submission.
An operator can require a dispatch identity and bind it to a credential. That
identity connects work to the agent assignment even when the display name changes.

There are two ways to start work. A project can approve a recipe with a fixed
command, directory and environment. Agents can submit it through MCP. A trusted
local worker can also receive permission to supply an executable and arguments
directly. The service runs the program under its own operating-system account
and records the requesting identity. This is delegation within a trust boundary.
It provides no isolation between untrusted users sharing that account.

Here is a small experiment with a running service and a trusted local credential
called `alice`. The command deliberately asks a question so that we can leave
the first terminal and return in another.

```sh
omq --client alice run --detach --interactive --key choose-variant-1 \
  --name "Choose a build variant" --priority 1 --estimate 60 \
  --description "Ask the operator which variant to build. Record the choice." \
  -- python -c "print('Selected', input('Variant? '))"
```

Suppose the returned ticket is 44. Close the submitting terminal. From another
terminal on the same host, run the following commands with the actual number.

```sh
omq --client alice attach 44
# Enter a variant at the prompt.
omq --client alice logs 44
omq --client alice wait 44
```

The supervisor owns the terminal. The client can leave with **Ctrl+]** and
reattach. Only one authorized writer can send input at a time. A reconnect
never resends keystrokes automatically. POSIX hosts use a pseudo-terminal.
Windows supports line-oriented input through a pipe. Full-screen native Windows
console applications remain outside the prototype's scope.

A normal foreground request also runs under supervision. Its client follows
output and returns the exit code. A detached request returns the ticket
immediately after acceptance. In either case the agent can move on while the
service waits for a slot. No agent has to poll for permission and then race
another agent to launch its program.

## Who sets the rules?

A project defines the meaning of its job types. A compiler project might use
`test` for a small shared check. A hardware project can use the same word for
an exclusive timing measurement. The scheduler resolves the type in its
project and records the applicable policy version. Renaming a ticket has no
scheduling effect.

The machine owner defines the overall budget, privileges and safety constraints.
The operator can change how eligible work is ranked while jobs are waiting.

| Mode | When it helps | How it chooses |
| --- | --- | --- |
| Balanced (default) | I want urgent work to go first while older jobs keep moving. | Add one point to the base priority for every five minutes of waiting. Higher scores win. Older tickets break ties. |
| Strict priority | I need an urgent result before any competing lower-priority job. | The higher base number wins. Earlier tickets break ties. A steady stream of urgent work can delay other jobs indefinitely. |
| Shortest | I need quick feedback from several experiments. | Prefer shorter known estimates, credit time spent waiting and protect long waits, including jobs without estimates. |
| Throughput | I want to use more of the machine overnight. | Greedily choose a combination that fills available CPU, RAM, GPU and off-screen slots, reconsidering the remaining capacity after each grant. |

| Selecting strict priority and keeping CPU and RAM free | Adjusting wait warnings, margins, reminders and priority names |
| --- | --- |
| [<img src="docs/media/capacity.png" width="410" alt="The operator can confirm strict priority for this machine. It keeps 20 percent CPU and 4 GB of RAM for other work.">](docs/media/capacity.png) | [<img src="docs/media/prefs.png" width="410" alt="Settings include a 20-minute wait warning, per-host margins, reminders every 10 minutes and three editable priority levels.">](docs/media/prefs.png) |

Suppose two jobs need the same machine exclusively. The first has priority 4
and has waited 50 minutes. The second has priority 5 and has waited 45 minutes.
**Balanced** gives both a score of 14, so the first ticket wins. **Strict priority**
starts the second ticket first. The assigned priorities stay at 4 and 5.

Shortest and Throughput protect waiting jobs after fifteen minutes. When exclusive
and shared jobs both wait, every mode alternates them in machine-wide work blocks:
up to 15 minutes of exclusive work, then up to 20 minutes of shared work, adjustable
per machine beside the CPU and RAM headroom. None of the
modes removes a prerequisite or makes an impossible request fit. Synchronous
children use their parent's allowance, so a build holding the last available
slot can still invoke its own test. Siblings share that allowance. A mode change
leaves existing grants in place. Separately, an operator can allow specific
urgent work to interrupt a job explicitly marked safe to restart from scratch.

Each machine owns its mode. A panel action across several hosts makes a separate
conditional request to each. If one host is offline, the others can still report
what they applied. Strict priority requires every selected host to be online and
advertise support. There is no global transaction across machines.

## How the parts fit together

```mermaid
flowchart TB
    Agent["AI agent"] -->|approved recipe| MCP["MCP endpoint"]
    Shell["Terminal and CLI"] -->|request or attach| API["Local HTTP API"]
    Panel["Orca sidebar"] --> Worker["Approved worker on this host"]
    Worker -->|snapshot and edits| API
    subgraph Host["One execution host"]
      MCP --> Service["Queue service"]
      API --> Service
      Service --> Policy["Project rules and machine limits"]
      Service --> Decide["Shared admission and forecast logic"]
      Service <-->|transactions| DB[("SQLite in WAL mode")]
      Service -->|committed grant| Runner["Supervisor for one attempt"]
      Runner -->|heartbeat and result| Service
      Runner -->|start and supervise| Program["Requested program"]
      Runner --> Logs["Bounded output and recovery receipt"]
    end
```

**One service per execution host.** The daemon owns the local database and
serves both HTTP and MCP over loopback. A client that needs standard input and
output for MCP can use a small forwarding process. The optional Orca worker on
a paired host talks to its local service. A connection failure cannot redirect
a remote edit to the machine in front of me.

**One writer for decisions.** SQLite stores tickets, grants, attempts, settings,
changes and outcomes. The daemon serializes changes. Write-ahead logging allows
durable local transactions without another database server. Larger output
streams live in bounded files. The panel and the forecast call into the same
decision logic as the live queue. Forecasting advances a copy of the state,
without granting real resources.

**A separate supervisor for each attempt.** Launching an operating-system
process cannot be part of a SQLite transaction. That boundary matters most
when something crashes between reserving resources and starting work.

```mermaid
sequenceDiagram
    participant A as Agent
    participant Q as Queue service
    participant D as SQLite
    participant S as Supervisor
    participant P as Program
    A->>Q: Submit with a stable key
    Q->>D: Record ticket or find original submission
    Q-->>A: Ticket
    Q->>D: Commit reservation and attempt identity
    Q->>S: Start supervisor for this grant
    S->>Q: Register waiting process and creation time
    Q->>D: Verify grant and record process identity
    Q-->>S: Allow this attempt
    S->>P: Start requested command
    loop While running
        S->>Q: Renew grant
        P-->>S: Output
    end
    S->>Q: Report result for this attempt
    Q->>D: Record outcome and release reservation
    A->>Q: Read result by ticket
```

If a reply disappears after submission, the agent can repeat the same request
with the same key. The service returns the existing ticket. Changing the payload
under that key produces a conflict. An attempt also has its own generation, so
a delayed completion from a previous attempt cannot finish a later one.

## What happens when something disappears?

| Failure | Expected behavior |
| --- | --- |
| The submitting shell closes. | The supervisor continues. The submitter can recover output and the exit code by ticket. |
| The plugin stops or never comes back. | Scheduling and execution continue. A missing worker can be flagged for review without automatically cancelling its work. |
| The service restarts quickly. | A surviving supervisor can reconnect. A job that finished during the outage can supply an authenticated completion record. |
| The service stays down. | The supervisor stops the process tree when its lease expires. Recovery checks process identity before reusing the reservation. |
| The machine reboots. | Durable state survives. Arbitrary in-memory processes cannot resume. Unverifiable outcomes stay unconfirmed. |
| An old client resends a change. | Machine, service instance and revision checks reject stale edits. The client must read current state. |

A ticket can be accepted exactly once for a given requester and key. That promise
ends at the boundary of the queue. A command might upload a file immediately
before power fails. A missing exit record cannot tell us whether the upload
happened. An operator must check the destination before retrying. This is why
the interface has an **unconfirmed** outcome.

## How estimates get better

When an agent queues a job it gives the person watching a short name and
one to five sentences explaining the goal and expected result. The estimate
is the agent's best judgment of runtime in seconds, excluding the wait.
The [submission tool](docs/SERVICE.md#connect-orca-and-agents) checks all three fields
before a new ticket is issued. Expand the job to read its description or
find it again in the machine's history.

An agent might expect a two-minute build with a warm cache but allow 30% for
extra work. With `--estimate 120 --uncertainty 30%`, the scheduler plans for
two minutes. The expected range is 84–156 seconds. Only an attempt still
running after 156 seconds triggers a request for a new estimate. The
[machine default](docs/SERVICE.md#estimate-intervals) absorbs small variations
on short jobs. A worker can also give an absolute margin such as `40s`.

Back to the 56-minute measurement. If we use it as an ordinary sample for an
18-minute workload, the next agent may reserve nearly an hour in its plan.
If we hide the retries, nobody sees how much time interference costs.
The two questions need different data.

* **How accurate was the plan?** History compares the original estimate with
  elapsed time from the first start to the terminal outcome, including retries.
  It keeps pre-start waiting separate. Successful jobs with an initial estimate
  contribute to the median absolute percentage error and the share within 20%.
  A six-minute estimate followed by a ten-minute run is four minutes over,
  about 67% of the original estimate. Editing it to ten minutes mid-run helps
  the live forecast while preserving the original error.
* **Did the agent allow enough variation?** The interval score compares the
  final attempt to the range recorded at submission. A result can be close
  to the estimate yet outside a narrow range. The panel reports the number
  of eligible samples alongside the percentage.
* **How long should the next clean run take?** The service looks for comparable
  successful first attempts of the same project, type, policy version, profile,
  size and resource shape. It excludes contaminated runs and nested children.
  With at least three eligible samples it can offer a median, a range and a
  sample count. The agent can use that evidence or explain why today's input
  changes the estimate.
* **How much work did this machine finish?** The rolling day shows successful
  tickets per hour, median waiting time and separate counts for failure,
  cancellation and uncertain outcomes. Three attempts at one successful job
  count as one completed ticket.

The first useful test of this design was simple. Start a program that asks a
question, disconnect the client, restart the service, then return to the same
prompt. A second agent must be unable to take over the keyboard. The program
must run once. That path now has an automated integration test, alongside
tests that kill a supervisor, keep the service offline and run two independent
queues. Real workloads and native Windows terminals still need field validation.

The question I want to answer when a job takes an hour is much smaller than
“is the machine busy?” It is **what happened to those sixty minutes, and what
can I safely do next?**

## Get started

This is a development preview. Use an isolated machine or a disposable test
environment while evaluating the service. Run one scheduler per machine budget.

| I want to | Start here |
| --- | --- |
| Explore with sample agents | [Run the offline demo](docs/TESTING.md#agent-demo) |
| Run a queue without an editor | [Install the service and CLI](docs/SERVICE.md) |
| Submit work from an agent or MCP client | [Agent workflow](docs/AGENT-WORKFLOW.md) |
| Connect a sidebar | [Configure the plugin](docs/PLUGIN.md#install-from-source) |
| Understand scheduling and recovery | [Architecture](docs/ARCHITECTURE.md) and [operating guide](docs/SERVICE.md#failure-and-recovery) |
| Verify or contribute a change | [Tests](docs/TESTING.md) and [quality gates](docs/QUALITY.md) |

### Try a local job

On an unused host with Python 3.9 or later, from a trusted checkout in a virtual environment,
run the following commands. Use a single scheduler for each machine budget.

```sh
python -m pip install .
omq init
omq serve
```

In another terminal with the same environment, submit a short command.

```sh
omq run --detach --name "Test the queue" --estimate 5 \
  --description "Check that a job can finish. Print a success marker." -- python -c "print('done')"
omq wait 1
omq logs 1
```

Replace `1` with the printed ticket. Closing the submitting terminal leaves the
supervised job alive. For input, request `--interactive` when submitting and
return with `omq attach ID`. The [operating guide](docs/SERVICE.md) explains
delegated execution, retained logs, platform limits, upgrades and recovery.

## Trust and licensing

The daemon launches approved jobs under its own operating-system account.
Use a trusted checkout, keep the service on loopback and protect the private
queue home. See the [security guide](SECURITY.md) before sharing access or
reporting a problem. The Orca integration is an independent plugin.

The source code, tests and documentation in this repository are available under
the [MIT License](LICENSE). Dependencies retain their own licenses. The Python
runtime dependencies are [psutil](https://pypi.org/project/psutil/7.2.2/)
and, on Windows, [pywin32](https://pypi.org/project/pywin32/311/).
Development tools are listed in [package-lock.json](package-lock.json) and
[tools/requirements.txt](tools/requirements.txt).

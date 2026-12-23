# Tests

Start a change with a failing test that describes observable behavior. Reproduce a
reported bug before fixing it. For refactors run the same focused tests before and
after. Every executable module needs a sibling unit test and every public function
must be exercised. Add component tests where a new boundary is introduced and an
integration test where a user-visible flow crosses boundaries.

## Run locally

From the repository root, run `bash tools/setup.sh` once. The test selector accepts
`node tools/tests.mjs <level> [component]`. It fails on an empty selection. The
[quality gates](QUALITY.md) collect coverage as part of the complete checks.

Every suite gets a random `MACHINE_QUEUE_TEST_RUN` marker. Each process the suite
starts inherits it. A detached `tools/reaper.py` holds a pipe to the selector. When
the selector dies, for example at its time limit or on a kill, the reaper ends every
marked process and its descendants. A suite whose processes outlive it fails, so a
test must stop what it starts.

```sh
node tools/tests.mjs unit
node tools/tests.mjs unit runtime
node tools/tests.mjs component panel
node tools/tests.mjs integration
node tools/tests.mjs fast
node tools/tests.mjs all
orca plugin test plugin --json
orca plugin check plugin --json
```

| Level | Boundary |
| --- | --- |
| `unit` | One module and its public functions. Inject clocks, fake process IDs, captured counters, host calls and HTTP responses. |
| `component` | A complete component with controlled collaborators, a synthetic DOM or a disposable local provider module. |
| `integration` | An end-to-end user path, with temporary data and dynamic loopback ports. |
| `fast` | Unit and component combined. No sleeps, live network, current queues or user settings. |
| `all` | All three levels, including integration. |

Keep plugin tests beside their modules, and standalone Python suites under
`tests/`. Use `<module>.<level>.test.ts`, `.mjs` or `.py`. Use `.fixture.` for
shared plugin data. Python tests use `unittest.TestCase` and the isolated loader
in `tools/python_suite.py`. The file mapping in `tools/shared.mjs` assigns tags.

| Tag | What to exercise |
| --- | --- |
| `setup` | Source selection, absolute path resolution, manifest, minimal generated copy, navigation opt-out. |
| `runtime` | Host identity, worker matching, CLI call boundaries, progress, badge, settings, stale requests and approval scope. |
| `provider` | Local child ownership and cleanup, clock skew, process accounting, policy projection, snapshot validation, priority changes and edge cases. |
| `panel` | Frame startup, locale, accessibility, elapsed clocks, graph, keyboard controls, forms, offline state and the complete two-machine flow. |
| `daemon` | Startup, access grants, dispatch identity, leases, transitions, reconciliation and admission orchestration. |
| `sqlite` | Migrations, crash-safe records, backups, history, estimate comparisons and rolling activity. |
| `admission` | Resolved policy, shared capacity, exclusive work, all modes, reservations, aging, release gaps, work blocks and projection. |
| `api` | Authenticated loopback routing, revision checks, role scope and MCP requests. |
| `demo` | Recorded MCP scenario, clock conversion, replay controls, workspace handoff and recovery. |
| `supervisor` | Process containment, heartbeat loss, terminal handling, exits, log bounds and platform adapters. |
| `cli` | Argument handling, authenticated client requests, terminal input, wait and log streaming. |
| `tools` | Static analysis, ratchet, branch and changed-line calculations, missing reports and rejection cases. |

The full suite also covers the top-level configurator, Python adapters and tooling
outside Orca's own test discovery. CLI checks must inspect both process exit status
and the JSON response. A successful transport with a failed inner result is a failure.
Keep live commands read-only. Verify writes only on disposable providers. The integration
test uses two servers with the same ticket number and verifies the exact POST,
confirmation, outage, recovery and subsequent progress, with the other server untouched.
For strict priority, verify that a mixed-version selection cannot send a write.
With two capable servers, check one confirmed write to each with its own previous mode.
Compare the base and effective priorities on the same waiting ticket. Move a known
start ahead of a partial estimate and confirm the edit still targets the same ticket.
Another integration test reads a waiting job over loopback HTTP. It follows the
reported dispatch through the real DOM controls and verifies a simulated paired
desktop selection with both host and workspace keys.

## Waiting client load

`.venv/bin/python tools/wait_load.py [--clients 60] [--seconds 30]` starts a disposable
daemon on an unused loopback port and measures, for the same clients and time, the daemon
alone, the earlier loop with one read per poll interval and the current held reads. Half
the clients follow a silent running job's log and half wait for queued jobs. It reports
authenticated reads, HTTP exchanges and CPU seconds of the daemon and the clients, and
takes about a minute and a half. Run it through the machine's queue like other test work.

## Desktop smoke test

Follow the [installation guide](PLUGIN.md) with a trusted source. Check empty, active,
long-wait and disconnected states, a narrow panel and both locales. A failed connection
must preserve the most recent view. Check the keyboard and pointer on graph nodes,
resize, help and priority controls. Confirm that a job opens the same sidebar workspace
as manual selection. Check the resulting host and workspace key using `orca window list
--json`. Exercise a duplicate name, a closed workspace and denied navigation. Never
change permissions just to satisfy a test.

```sh
orca plugin dev request local.machine-queue queue.read --data '{}' --json
orca plugin shot local.machine-queue --width 380 --out .quality/panel.png --json
orca plugin shot local.machine-queue --status-bar --out .quality/badge.png --json
```

Keep screenshots of live hosts and CLI output local. Only render synthetic
demonstrations for the README. A screenshot demonstrates rendering.
A navigation test requires a verified active workspace.

## Agent demo

Use Node 26 and Python 3.9 or later. A checkout prepared with `bash tools/setup.sh`
is ready. For a fresh checkout without Orca, install just the demo dependencies
from the repository root.

```sh
npm ci --ignore-scripts
python3 -m venv .venv
.venv/bin/python -m pip install .
npm run demo
```

In Windows PowerShell use `py -3 -m venv .venv` and
`.\.venv\Scripts\python.exe -m pip install .` for the two Python commands.
The Python environment is private to the checkout. The command needs permission
to bind two temporary loopback ports. No service installation, model credentials,
paired hosts or plugin permissions are required.

Open `.quality/demo.html` in a browser. **Play** advances the recording every nine
seconds. Clicking the panel pauses playback. Use the step list or the left and
right arrow keys to compare two moments. The file embeds all its data and code.
It can be copied by itself. Generating it again runs a fresh scenario.

| What to inspect | Expected observation |
| --- | --- |
| 09:00 · Atlas | Two shared jobs start. A measurement waits for exclusive access. The forecast is 14 minutes. |
| 09:02 · Beacon | A review blocks a preview and two dependent jobs. Open the simulated worker from **Needs you**. |
| 09:03–09:04 · Beacon | Approving blue releases the preview. Changing this host to shortest first puts the one-minute check ahead of the higher-priority export. |
| 09:08 · Atlas | The exclusive measurement starts when the build finishes. |
| 09:10 · Atlas | Compare steps 6 and 7. Progress stays at 20 of 100 while a new estimate moves the forecast to 09:18 with one minute of uncertainty. |
| 09:12 · Atlas | The HTTP service and SQLite connection reopen. The same attempt still has its original start time. |
| 09:18 · History | Three successes on each host. The measurement waited eight minutes and ran for ten. Its original estimate was six. |

The [recorder](../tests/demo/record.py) uses production handlers on ephemeral
ports, separate worker grants and temporary database directories. Test doubles
provide lease heartbeats, completion receipts, device samples, the clock and the
Orca host. No commands from a project run. A response in the replay advances to
the recorded decision. It cannot change a queue. Only the HTML file survives
the run. Keep it out of Git.

With the full development setup, `node tools/tests.mjs all demo` also exercises
agent isolation and rejection of a stale write after the restart. The wider
integration suite below covers real OS processes.

## Standalone recovery

The runtime alert tests inject the attempt clock and a recording Orca transport.
Cover the exact deadline, a revised total, clearing the estimate, live interval
changes, retries, stale deliveries and a reopened SQLite store. Use isolated
loopback hosts for the panel edit and reopen the panel to verify the server
keeps the setting. Never send test alerts to an actual Run.

Short commands such as the Orca transport run through one bounded helper. Run
`node tools/tests.mjs integration supervisor` to check it with real processes. A
command whose descendant holds its output must return at the limit with no
descendant left. A command that exits while a descendant still holds the output
must answer at once with its exact bytes.

Run `node tools/tests.mjs component supervisor` for the runner boundary and
`node tools/tests.mjs integration daemon` for real subprocess recovery. The
integration harness launches disposable hosts on OS-selected loopback ports,
controls progress with explicit readiness signals and uses temporary SQLite
databases. The Orca transport is simulated. The plugin worker and provider
run in fresh Node processes against the same daemon used by the CLI and MCP.

The suite disconnects observers, kills a supervisor, stops and restarts the
service, leaves it down beyond lease expiry, recovers a completed result,
checks exclusive terminal ownership, repeats submissions and runs two isolated
hosts. A service restart invalidates old editor changes. A client restart
cannot release another job's resources. A real operating system reboot, a native
Windows console and cross-host networking still need platform verification.
Synthetic Windows adapter tests do not establish native Windows compatibility.

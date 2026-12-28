# Use the Machine Queue panel in Orca

## Install from source

Use Orca 1.4.313 or a compatible later version, its CLI on `PATH` and Node 26 for setup.
The `--no-navigation` installation also supports Orca 1.4.312.
Use Git Bash on Windows. The optional local service and ordering adapter require
Python 3 on the worker's `PATH`. [Start the standalone service](SERVICE.md#install-from-a-trusted-checkout) first or supply
an existing trusted provider descriptor. Run from the repository root.

```sh
node configure.mjs "$HOME/.omq/orca.json"   # prints the load command for the private folder
plugin="$HOME/Library/Application Support/orca-machine-queue/plugin"   # Windows: $LOCALAPPDATA/orca-machine-queue/plugin
orca plugin validate "$plugin" --json
orca plugin dev load "$plugin" --json
orca plugin open local.machine-queue --panel queue --json
```

`configure.mjs` writes the plugin to a private folder outside the checkout: macOS
`~/Library/Application Support/orca-machine-queue/plugin`, Windows `%LOCALAPPDATA%\orca-machine-queue\plugin`,
Linux `$XDG_DATA_HOME` or `~/.local/share`. `--output <folder>` picks another one. Orca runs later edits in a
development folder without asking again, so the loaded copy must not sit where agents edit code. Only an explicit
`configure.mjs` changes it, and every run replaces its source files completely. The plugin stays a development
plugin because Orca serves `plugin dev request`, which paired machines use to reach each other, only to development
plugins. An earlier setup loaded `.local` inside the checkout: unload it with `orca plugin dev unload <checkout>/.local`
before loading the private folder.

Review the requested access in Orca. A trusted Node worker runs with your account's
permissions. The plugin reads its own settings, discovers paired runtimes and workers
with the CLI, reads provider HTTP endpoints, and sends conditional edits to the selected queue.
A configured service and admission module can execute local Python code. Only use
reviewed files from a trusted checkout. The default configuration requests
`workspace:read` and `workspace:write` for opening an existing workspace. These
capabilities allow broader workspace operations than the two methods used here.
Click **Submitted by** to look up the worker. An arrow opens the verified
workspace by its desktop ID, machine and path. **Find in Orca** checks again
for a route that appeared since the last poll. Some Orca versions omit paired
worktrees from the desktop API. If there is no direct route, copy the selected
workspace name, open **Search everything** (default ⌘K or Ctrl+K), paste it
and check the host before selecting a result. The name is never used to open
a workspace automatically. For a direct shortcut to a paired workspace,
right-click the workspace in the left sidebar and choose **Open in New Window**
if available. Leave that workspace visible in its own window. After refresh, the
job title, worker link and requests can bring that window forward with
`orca window focus`. The plugin verifies the paired worktree and the local window's
owner and current view before switching. Without a matching window the lookup shows
the name to select in the left sidebar. The plugin never simulates input or
changes the project tree. Pass `--no-navigation` to omit both workspace grants.

The desktop also requests `notifications:show` and `storage:own`. Orca shows one
notification when a manual job starts or a new decision arrives, even when the
panel is closed. This includes paired machines. A scheduled window stays silent
until its first running snapshot. To mute this feature, turn off **Notify me when
a machine needs me** in Panel settings or in Orca's Machine Queue settings.
Both controls edit the same switch, which defaults to on. Job names, window
captions and questions may be visible on a locked screen.

The worker stores opaque identifiers before requesting delivery. Restarting Orca,
reconnecting or turning the switch back on will not resend recent requests. A
denied or uncertain delivery is logged once. Check **Needs you** for pending
work. The host controls sound and the notification API has no click callback.
The `--no-navigation` build for paired machines omits the switch and both grants.

If the CLI reports `approval_required`, review the exact grants and follow the
fresh approval instructions for that runtime. The approval is specific to the
plugin and manifest. Loading the plugin here does not install it remotely.

To send machine and job CPU samples from a paired host, run the setup there using
its own provider descriptor. Use `node configure.mjs /path/to/orca.json --no-navigation`,
then validate and load the private folder it prints on that host. This mode requests only `settings:own`
from the Orca API. The trusted worker still runs with the host account's OS access.
Check the approval on each machine. The desktop discovers the worker on refresh
and reads `queue.local` through the paired runtime. The first CPU sample establishes
a baseline. A percentage requires a second sample.

Load the generated private folder, never the unconfigured source tree. No npm
dependencies are required to run the plugin. Keep the trusted provider paths available.
After a fast-forward update repeat the configuration and load steps. A second argument to `configure.mjs` can
point to a permanent provider directory when the descriptor came from a temporary
worktree. The original source files are left untouched.

## What to look for

- Open **Machine Queue** via the project palette command, the sidebar icon or the
  status-bar problem count. The panel opens on the first connected machine.
  If all machines are offline it shows the first tab. Your selected machine
  stays selected through outages and changes in tab order.
  Point at the connection icon for the transport, timestamp and most recent error. After one missed read
  the last snapshot is read-only. Three consecutive misses raise the visible alarm.
  An amber triangle counts warnings, including long waits and orphaned jobs.
  A red icon counts errors such as deadlocks and missing processes. Hover over
  the corresponding icon on a job for details.
- **Panel settings → Long wait warnings** marks jobs waiting to start for more
  than 20 minutes by default. Choose a whole number from 1 to 1440 minutes or
  uncheck the option and save. This changes the job icons, machine counts and
  status bar for all machines in this panel. The queue keeps its scheduling
  policy and its separate reminders for running jobs without estimates.
- Compare current CPU utilization beside each machine name. A dash means no live
  reading. During an outage the selected host keeps its most recent percentage
  marked **Last**. Point at the CPU value to see the logical processor count.
- CPU percentage, when reported, is measured across the machine's logical processors.
  A thread count alone describes capacity. RAM is the provider's last free-memory
  sample.
- **Timeline** is the job list. Each live ticket appears once, with its number,
  priority, access and status icons, time bar and estimate. The counts above the scale
  separate running jobs from waiting jobs. Select the number or the bar to
  expand the job in place. Press Enter or Space on a focused number to do the
  same. Select it again or press Esc to close it. The card shows the name,
  description, type, time, priority, reservations, measured CPU, current
  wait reason and worker where available. Zero reservations
  are omitted. A dash means unknown. Exclusive jobs require the machine to
  themselves. An explicit request shows its reason. Light work shows **Light**
  beside its type and **No reservation** as its access, and both sides of an
  overlap name each other's tickets. The history repeats these notes. A missing process has an unknown outcome. History preserves the
  description when available. Older jobs may show just their technical label.
- **+5** beside a ticket means its assigned priority is 5. Higher numbers win.
  Zero appears as **Normal** by default, or **0** in a narrow sidebar. A dash
  means the queue omitted the priority. Hover over a ticket, its time bar or
  its dependency node to see the full number, level name and any waiting bonus.
  Expand the ticket to see how the host arrived at the current score. Changing
  a level name leaves its assigned value intact.
- When a forecast is incomplete, the timeline lists the known start times in
  order, followed by jobs whose starts are unknown. Jobs with the same start
  retain the host's order. The current blockers graph remains independent.
- On the timeline and dependency graph, a padlock means exclusive access, two
  people mean shared access and a question mark means the source omitted the mode.
  A separate person with a clock marks a future manual step. A person with
  an exclamation mark means you can respond now. The same icons appear on
  the cards. Hover over a ticket or graph node for its job name, requested
  access and the question. Expand the row for the expected local time of
  your step when the host can supply it. A tilde marks an estimate.
  Wider nodes show the short name supplied by the agent, falling back to the job
  label. Narrow nodes keep the job type beside the ticket.
- The stopwatch measures running time. The hourglass measures queue time. The panel
  advances these locally from the server clock. Timings marked `~` are estimates.
  The **Estimate** column shows total runtime in **min:sec**, excluding the wait.
  For example, `~1:20` means about 80 seconds and `~80:00` means about 80 minutes.
  Hover over a duration for hours, minutes and seconds. Select it to open its
  editor in the same row. The form says whether the change affects the queue
  or lasts only in the viewing session. Check the source of a suggested duration.
  Expand a running card to compare its estimate, elapsed time and time remaining
  or overrun. A historical median is a suggestion from this machine.
- On a compatible host choose **Machine default**, **Percent (%)** or **Seconds**
  in the same editor. The estimate stays at the center. For example, 2:00 ±30%
  means 1:24 to 2:36. The shaded end of the bar marks this range given the
  projected start. The queue's range comes from the machine's simulations.
  The rightmost scale label can extend past the central forecast.
- Under **Panel settings → Default estimate margins**, each machine has its
  own percentage and minimum seconds. The service uses the larger value for
  any job without an override, including running jobs. Offline controls stay
  disabled. If a write fails, check the named host. Already saved hosts keep
  their changes. **History** shows how many successful attempts fell inside
  the original intervals and how many had enough evidence to count.
- An amber **No estimate on the queue** label means that the running job has
  no declared time, even if history suggests a duration. A red overrun shows
  the time beyond the current attempt's upper limit (the estimate on older sources). Expand the row to read
  the warning. Waiting jobs use their own wait indicators.
- Open **Panel settings** with the sliders and set **Reminders** to 1–1,440
  whole minutes. Save once for all connected queues. A provider with an
  offline machine gets the saved interval on a fresh read when it reconnects.
  An ambiguous write or a newer host edit requires review. Check the message
  in settings and re-enter the interval to issue a fresh change.
  Opening settings or editing priority names alone preserves existing intervals.
- For older sources that only provide a display
  name use `Title — Short description` within their name limit. Existing names
  with a centred dot also split at the first separator. A supplied description
  takes precedence. Plain labels without a description remain unchanged.
- On the timeline the blue marker separates elapsed time from future estimates.
  The solid section shows time since start. Moving stripes indicate activity.
  Red shows time past the upper limit. Dashed bars are estimates. Check the start
  and end labels for clock times in the viewing machine's time zone.
  A partial forecast can include a duration on the right even when the queue
  cannot predict a start. The row then shows the elapsed wait. When available,
  the panel shows the first such job's RAM request, free RAM and the queue's
  reserve for context. It never schedules a job from those numbers. The bar
  returns as soon as the queue reports its start and finish.
  An unknown finish can shift later bars to a relative forecast. Its caption names
  the job that must finish first. A disconnected host freezes at the last reading.
- The next shared start tells you when shared work could begin. Use a ticket
  beside that time to see the job. The exclusive total adds up the remaining
  durations of exclusive jobs across the queue. They can run at different times,
  with shared work in between. Expand the total to see groups of long jobs
  from the same worker. Select a ticket to inspect it. No response is required.
- **Scheduling** applies to the selected host. Choose **Balanced**, **Strict priority**,
  **Shortest first** or **Resource utilization**. Balanced adds credit for waiting.
  Strict priority compares base values alone and can delay less urgent work
  indefinitely. It requires every selected host to be online and advertise
  support. Select **All machines** to confirm one change per
  listed host. Mixed modes and individual results stay visible. A disconnected
  host receives no deferred change. Existing jobs keep running.
- In **Queue**, above **Timeline**, expand **Keep for me**. Enter the percentage
  of CPU and GB of RAM to leave for your own work on this machine. Check the
  effective budget after saving. For example, keeping 25% on a 28-thread host
  leaves 21 threads for new reservations. The setting does not throttle running
  processes or cap actual operating system usage. An older service shows
  **Update required** and disables controls it cannot apply.
- **Needs you** lists questions from workers across connected queues.
  A raised hand beside a machine name indicates requests that need you now,
  even on another tab. Hover for the count on that machine. If the machine
  is offline, the tooltip identifies the last known state.
  It also shows jobs explicitly submitted for a person (`manual: true`) once
  they start. A visible window or type prompt alone does not trigger a hand
  icon, a notification or a stop button. Older providers without the flag
  can still submit independent questions. A question can block a job before it starts. Only
  questions explicitly attached to a ticket appear beside a job. Upcoming
  checks stay out of the badge count until the job starts or a question arrives.
  The inbox identifies the affected machine and any reported blockers.
  Each entry names its machine. Open the linked Orca workspace and answer in
  the requesting worker's conversation. If multiple workers share the workspace,
  choose the named conversation. Following the link leaves the question open.
- **End manual job** appears in a running job's expanded card when its provider
  supports stopping that manual process. Open it directly or follow **Show job**
  from **Needs you**. Save your work first. Confirm the machine and ticket to
  stop the process tree, or press Escape to leave it running. The queue records
  cancellation. Send your findings and any review decisions in the worker's
  conversation. A question alone cannot authorize a stop. If the connection
  drops, check the job and its history before trying again.
- **History** belongs to the selected host and shows actual outcomes, duration,
  attempts, exit code and original and revised estimates when available.
  Services with daily totals aggregate a rolling 24-hour window across all
  completed tickets, even when only a page of results is visible. Hourly bars count successful
  tickets. Median wait excludes execution time. Accuracy compares the initial
  estimate to the observed runtime of successful tickets that had an estimate.
  The panel shows the median absolute error as a percentage of the estimate,
  the number within 20%, overruns and the sample size. A job that ran 10% longer
  than planned is both within tolerance and over its estimate. If the machine only
  reports a page of results, the panel computes the same chart, wait, outcomes
  and estimate errors from that page alone. A note above the numbers warns that
  older records may be missing. A valid host aggregate always takes precedence.
  On hosts without
  outcomes, the tab keeps up to 50 jobs last seen running during this plugin session.
  Their duration is a lower bound. Their finish time and outcome remain unknown.
- If no future interval can be placed, **Timeline** shows measured time in the
  current state. Solid bars extend from the start of the run or wait to the right
  edge, marked **Now** or **Last snapshot**. Dashed forecasts return when a duration
  becomes available. Each active job has one bar, including nested work.
- **Forecast** shows projected start groups when the provider can supply them.
  Jobs in a group may start together. With host estimates, arrows connect each
  start to jobs due to finish at that instant. **Current blockers** shows actual wait edges.
  Solid purple arrows represent logical dependencies, dashed gray arrows show ordering, and red
  marks reported cycles. Arrows appear on hover or keyboard focus. **All arrows**
  expands every connection on the selected host. Click a node to select the job
  and expand its card while keeping the graph in view. The same blue border
  marks both. **Show job** scrolls to the card. Its inner ticket number brings
  you back to the node. Click the selected node again,
  collapse the card, use **×** or press Esc to clear both. Choosing another job moves the
  selection. It clears when the job leaves. Drag the handle to change height.
  Double-click it to fit the full graph.
- Select a waiting job's priority, choose a level and confirm in the same card.
  **Unlisted · 4** means that the queue received a base priority of 4 and the
  panel has no name for it. Hover to see the available values. Another client
  may have sent that number, or you may have changed your list since submission.
  Changing the list leaves existing jobs untouched. The scheduler owns any waiting bonus.
  The worker checks the host, PID, time, ticket and old priority before a single
  write. A timeout can leave the result unknown. Check the refreshed value.
- Click a job title marked ↗ or the linked worker name to open the
  workspace shown on the left in Orca. It selects the existing workspace, which
  can contain more than one agent tab. No new agent or terminal is launched.
- Use [agent instructions](AGENT-WORKFLOW.md) to include a worker assignment
  and a runtime estimate when submitting a job. The reverse worker list links
  back to its tickets.

## Configure a source

`omq init` generates the standalone source descriptor. The worker reads
the host's actual port and scoped panel credential from private local files.
Remote workers use the paired route. A token never enters the manifest.
The worker never sends the panel token either: each loopback request takes a
challenge from `GET /v1/challenge` and proves the panel principal with
`Authorization: OMQ-Proof id=panel, …`, and only a reply carrying a valid
`X-OMQ-Proof` counts ([HTTP reference](SERVICE.md#http-reference)).
Use [the host's authenticated MCP bridge](SERVICE.md#connect-orca-and-agents).

### Existing HTTP providers

For an existing service that supplies the panel contract, adapt the following
example descriptor to the provider. This transport has its own discovery and
MCP settings.

```json
{
  "source": "machine-queue-http",
  "mcp": true,
  "command": "Machine Queue: Open panel",
  "hosts": "./hosts.json",
  "portVariable": "PROJECT_QUEUE_PORT",
  "hostVariables": { "Windows": "PROJECT_WINDOWS_HOST" },
  "service": "./server.py",
  "admission": "./admission.py",
  "localToken": "~/.project-queue/local-token",
  "mcpBridge": "./mcp_bridge.py"
}
```

Only `source` and `hosts` are mandatory. The host file supplies a shared `port` and
a `machines` map keyed by host name, with `host` and optional IPv4 `fallback` for
each. The explicitly selected `service` must implement the provider's Bash-path,
`--host` and `--port` arguments. An optional `admission` module must implement the
trusted Python `Job` and `decision` interface described in the
[architecture](ARCHITECTURE.md). Omit those fields for an external HTTP-only
provider. The view and its typed `QueueSource` contract are independent of Python.

The plugin reads paired Orca servers first. It skips unrelated SSH aliases.
An approved development peer can answer loopback requests over Orca. Otherwise
the worker uses the paired server's address with the queue's HTTP port. The project's
host list and `GET /api/machines` are a fallback when no paired runtimes are
available. The adapter reads `GET /api/snapshot` and posts to `/api/priority`,
`/api/estimate`, `/api/mode`, `/api/reminder`, `/api/headroom`, `/api/blocks` and `/api/end-manual` on the target machine according
to provider support. A provider with an `/api/peer/` relay may add two reply headers.
`X-Queue-Peer-Addresses` lists, separated by commas, the addresses at which it verified
the peer's pinned certificate. The panel then recognizes the peer after its address
changed. `X-Queue-Offline-Since` on a 503 reply gives the Unix time in seconds of the
peer's last answer, and the panel shows it. Use plain HTTP only on a trusted network. An IP allowlist
cannot identify a person. Keep authorization for sensitive operations separate.

`localToken` names an owner-only file holding a token of 32 to 256 URL-safe
characters. The worker reads it again for every loopback request to the provider's
own origin under `/api/`, refuses redirects and never forwards it to a paired address.
It never sends the token itself: while the provider is down, another account could
listen on its port. Each request first takes a single-use challenge from
`GET /api/challenge` (`{"challenge": "<22 URL-safe characters>"}`) and sends
`Authorization: Queue-Proof challenge=<c>, nonce=<n>, proof=<hex>`, where `proof` is
HMAC-SHA256 with the token as key over the lines `machine-queue proof v1`, `client`,
the challenge, the nonce, the method and the path. The provider spends the challenge
and replies with `X-Queue-Proof`, the same HMAC over `machine-queue proof v1`, `server`,
the challenge and the nonce. The worker drops any reply without it. A leading `~/` means the home directory of the
user running `configure.mjs`. The token never enters the manifest. `localToken` and
`mcpBridge` exclude the scoped `credential` of the standalone source.

Set `mcp` only for a provider that serves the [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
at `/mcp`. The generated manifest contributes the single loopback URL under
**Orca → Settings → MCP servers → From plugins**. It starts no per-agent process.
Orca adds no headers to such a URL, so a provider that requires a local token sets
`mcpBridge` to a stdio script instead. The manifest then runs
`python -IB <bridge>` for each agent, and the bridge adds the token to every message.
Agents started before the change keep the old URL until they restart.
Use `--no-mcp` to omit it, independently of `--no-navigation`. Review grants when
loading a new manifest. The URL is fixed at configuration time. Change the
provider port in its configuration or environment and rebuild the development
copy to move it. Panel port overrides alone cannot change a manifest already
registered with Orca.

## Customize the panel

Set the panel language under **Orca → Settings → Plugins → Machine Queue**.
Choose **Match Orca**, **English** or **Polish**. Other locales fall back to
English. The sliders beside Refresh open **Panel settings**. Add, rename or
remove levels, enter a distinct whole number for each and save. Restoring
defaults re-enables automatically translated Low, Normal and High labels.
The queue service checks each requested value against the caller's permissions.

Every agent supplies its own runtime estimate. Old prefix rules are ignored.
For existing HTTP providers, under **Connection settings** leave the port fields blank
for automatic discovery. Changing a provider port never changes Orca pairing.
The independent service manages its own port and hides these fields.

Older settings are read until you save the new form. Save updates the entire
group using the plugin's own settings permission. A detected edit in another
window requires reopening the form.

## Develop

```sh
bash tools/setup.sh
bash tools/install-hooks.sh
node tools/tests.mjs unit panel
bash tools/quality.sh merge
bash tools/quality.sh check
```

See [working agreements](../AGENTS.md), [testing](TESTING.md), the
[quality ratchet](QUALITY.md) and [measurement history](quality-history.csv).
This preview uses the development loader. Verification runs locally.

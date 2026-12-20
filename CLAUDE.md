# Machine Queue

Read [AGENTS.md](AGENTS.md) before working here. It contains the same rules for all agents.
Read the local `CLAUDE.md` files along the path you edit.

## Stage boundaries and Orca capabilities

The [component diagram](docs/ARCHITECTURE.md) documents the `QueueSource` interface.
An alternative source can supply snapshots, projections, host enrichment and priority
changes without changing panel code. Keep project endpoints, command names, executable
paths and environment keys in the explicitly selected descriptor. Never import a
scheduler or service from an untrusted worktree. This source preview is installed
from a reviewed checkout. The plugin has no catalog entry.

For Orca 1.4.313 and plugin host API 1.10, the trusted worker runs on its approved
machine. The host API has `workspace.list` and `workspace.open`. It lacks paired
runtime enumeration, remote process supervision, worker inventory, a cross-host
panel-open method and a structured-chat reveal method. The paired computer may have
workspaces that the local list omits. Use the CLI for discovery, the palette action,
and live dispatches. Select by machine and exact path. A legacy provider sometimes
only reports a basename and can omit the waiting job's path, dispatch, progress and
expected time entirely. Never infer identity from a task label alone.

`worktree activate --environment` addresses the other machine's window.
`terminal switch` targets a terminal and can refuse structured chat. If a target
is missing from the desktop API, show the host and sidebar name for manual
selection. Never simulate clicks or change the project tree. No SDK call currently opens a specific agent
tab in a paired workspace on this desktop. A common worktree can contain several
tabs. Prefer a native cross-host workspace-and-session selector when one is available.

The approved worker may start a configured local provider on loopback if the listener
refuses a connection. It refreshes its own child on an observed source or port change.
It leaves independently installed services alone. `terminal create` opens a user-visible
terminal. `plugin dev load --environment` requires files already present there and
separate approval. Only a loaded development peer accepts `plugin dev request`.
Pairing does not authorize file distribution, installation or persistent service
management. SSH aliases alone do not identify a queue.

The [independent service](docs/SERVICE.md) owns the database, scheduling and
command lifetime. An existing HTTP provider remains a separate choice. Never let
the plugin start a second scheduler or forward credentials to a paired address.
See [DESIGN.md](docs/DESIGN.md) for deployment boundaries and migration.

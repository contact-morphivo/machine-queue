# Machine daemon and CLI

This package must run without a project checkout, a shell script, Node or Orca.
Only the daemon writes SQLite. Keep authentication, policy resolution, admission,
storage, supervision, transport and presentation separate. Do not execute shell strings.
Treat credentials and execution payloads as private. Preserve leases on ambiguous exits.
Supply matching tests in ../tests and keep the API reference in ../docs up to date.

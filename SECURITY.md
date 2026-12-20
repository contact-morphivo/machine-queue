# Security and privacy

Machine Queue is a development preview. The current source on `main` is the
target for fixes. Evaluate it with synthetic jobs in a private environment.

## Report a problem

Use **Security → Report a vulnerability** in this repository to contact the
maintainer privately. Include the commit, OS, steps using synthetic data and
the permission boundary you expected. If the private form is unavailable,
open a public issue asking for a private reporting channel. Keep the details
of the vulnerability out of that issue.

Never attach credentials, the queue home, a real job database, unedited logs
or screenshots of private workspaces. Replace real hostnames, file paths,
commands, prompts, dispatches and ticket labels in a reproduction.

## What the service can do

- Jobs run with the operating-system permissions of the daemon. A named worker
  identifies the requester inside the service. It provides no OS sandbox.
  Only give `--local-exec` to a client you trust with that account.
- Keep the service on loopback. Provision each host separately. Use an agent
  credential for approved recipes and a panel credential for the sidebar.
  Keep tokens out of prompts and URLs. Clients prove a credential to the local
  port with a single-use challenge and never send it. A nested job proves its
  inherited parent handle the same way. The stored verifier is the
  key of that proof, so protect database and policy backups like the tokens.
- The queue home contains credentials, private policy, a database and retained
  output. Restrict its permissions and protect its backups. Terminal input
  can be echoed into logs. Desktop notifications can show job names.
- Review the provider, plugin code and requested grants before enabling the
  trusted worker. Changes to a loaded development directory may run locally.
  Keep sample deployments separate from live machines.

See the [service permissions](docs/SERVICE.md#delegate-execution-to-a-worker)
and [plugin setup](docs/PLUGIN.md#install-from-source) for the controls available
to operators.

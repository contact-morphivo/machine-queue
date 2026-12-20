# Machine Queue contributor guide

Read this guide, [the architecture and glossary](docs/ARCHITECTURE.md) and the local
`CLAUDE.md` in each directory you touch. Follow the closest file for local conventions.
Keep human instructions, source comments, commit messages and documentation in English.

## Working agreements

- Work on one small issue and branch from current `origin/main`. Record the branch, decisions,
  evidence and remaining work on the issue. Use a pull request for every change to `main`.
  Link the issue, give a reproduction and include local verification results in a PR comment.
  Keep examples synthetic and release material free of private names, host identifiers and credentials.
- Inspect `git status` and the diff before staging. Name files explicitly. Never use `git stash`,
  `git add -A`, bulk checkout or force-push. Preserve other people's work. Write each commit
  subject as one descriptive English sentence explaining the change and its purpose.
- Define new concepts in the glossary first. Update the diagram before changing boundaries.
  Organize directories by responsibility. Add a short local `CLAUDE.md` to each new source,
  test, tools or documentation directory. Give each component a narrow interface and tests.
- Maintain one source of truth for data and one implementation of each behavior. Bind project
  data explicitly. Keep machine names, addresses, paths and project policy out of shared code.
  Name shared constants once. Keep protocol values, timeouts and layout dimensions in their
  owning module. Never reproduce a scheduler's admission, priority or detection rules in a view.
- Keep refactoring behavior-preserving. Run the same focused tests before and after. Separate
  behavior changes from moves. Exercise empty, offline, busy and stale states in isolation.
  Use disposable providers for writes. Observe live queues without changing other people's jobs.
- Keep generated types, credentials, local configuration, snapshots, dependencies, coverage
  and raw reports out of Git. Do not publish, deploy to another host or approve new permissions
  without the owner's instruction.

## Verification

Follow [QUALITY.md](docs/QUALITY.md) and [TESTING.md](docs/TESTING.md). Install the local
hook with `bash tools/install-hooks.sh`. During development run the nearest tests. Run
`bash tools/quality.sh gate` on the index before a commit, `bash tools/quality.sh merge`
before main and the full `bash tools/quality.sh check` before release. Local checks are
authoritative. Keep test suites deterministic and independent of running queues.

The complexity ceiling for a new function is 15. Other upper bounds only fall and coverage
floors only rise. Tighten with the script. Only the owner can approve a relaxation. Record the
date, explicit instruction, old and new values and reason in `docs/QUALITY.md`. A failing check
requires a fix or an explicit exception. Never change a threshold just to pass.

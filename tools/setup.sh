#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node -e 'if (Number(process.versions.node.split(".")[0]) !== 26) throw Error("Use Node 26 for the pinned coverage format")'
npm ci --ignore-scripts --no-fund --no-audit
python_command="${PYTHON:-python3}"
if ! command -v "$python_command" >/dev/null; then python_command=python; fi
"$python_command" -m venv .venv
python_command=.venv/bin/python
if [ -x .venv/Scripts/python.exe ]; then python_command=.venv/Scripts/python.exe; fi
"$python_command" -m pip install --disable-pip-version-check -r tools/requirements.txt
"${ORCA_CLI_COMMAND:-orca}" plugin types plugin --json

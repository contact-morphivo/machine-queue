#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  gate|merge|check|tighten) exec node tools/workspace.mjs "$@" ;;
  *) echo 'Usage: bash tools/quality.sh gate|merge|check [--record]|tighten' >&2; exit 2 ;;
esac

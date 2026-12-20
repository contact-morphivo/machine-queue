#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
hook=$(git rev-parse --git-path hooks/pre-commit)
marker='# orca-machine-queue staged checks'
if [[ -f "$hook" ]] && ! grep -Fxq "$marker" "$hook"; then
  printf 'Existing hook preserved at %s. Add bash tools/quality.sh gate to it.\n' "$hook" >&2
  exit 1
fi
mkdir -p "$(dirname "$hook")"
printf '%s\n' '#!/usr/bin/env bash' "$marker" 'exec bash tools/quality.sh gate' > "$hook"
chmod +x "$hook"
printf 'Installed %s\n' "$hook"

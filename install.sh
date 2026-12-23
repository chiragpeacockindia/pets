#!/usr/bin/env bash
# One-shot install: build + install CodexPets.app, launch it, wire up Codex hooks.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"

"$ROOT/build.sh" --run
python3 "$ROOT/scripts/install-hooks.py"

echo
echo "Codex Pets is installed and running (look for the paw in the menu bar)."
echo "Restart Codex Desktop if it was open, then send it a prompt to see the pet react."

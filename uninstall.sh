#!/usr/bin/env bash
# Remove the app, the login item and the Codex hooks. Backups stay in ~/.codex.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"

pkill -x CodexPets >/dev/null 2>&1 || true
rm -rf "/Applications/CodexPets.app"
rm -f "$HOME/Library/LaunchAgents/com.chirag.codex-pets.plist"
python3 "$ROOT/scripts/install-hooks.py" --uninstall
echo "Codex Pets uninstalled. Log file left at ~/Library/Logs/CodexPets.log"

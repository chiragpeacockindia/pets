#!/usr/bin/env python3
"""Install (or remove) the Codex Pets hooks for Codex.

What it does:
  1. Adds Codex Pets' hook bridge to ~/.codex/hooks.json for every hook event
     Codex supports. Existing hooks (e.g. graft) are preserved untouched.
  2. Codex requires non-managed hooks to be trusted by content hash before it
     runs them. Right after editing hooks.json, this script asks
     `codex app-server` for each Codex Pets hook's key and currentHash and
     writes matching `[hooks.state."<key>"] trusted_hash = "..."` tables into
     ~/.codex/config.toml (inside a clearly marked block). Only Codex Pets'
     own hooks are trusted — other hooks are left exactly as they were.
  3. Backs up hooks.json and config.toml before every change. Idempotent.

Usage:
    python3 scripts/install-hooks.py            # install / refresh
    python3 scripts/install-hooks.py --uninstall
"""

import json
import os
import re
import select
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOOK_SCRIPT = ROOT / "hooks" / "codex-pets-hook.sh"
HOOKS_PATH = Path.home() / ".codex" / "hooks.json"
CONFIG_PATH = Path.home() / ".codex" / "config.toml"
MARKER = "codex-pets-hook.sh"
TRUST_BEGIN = "# >>> codex-pets hook trust >>>"
TRUST_END = "# <<< codex-pets hook trust <<<"
TRUST_BLOCK_RE = re.compile(r"\n?" + re.escape(TRUST_BEGIN) + r".*?" + re.escape(TRUST_END) + r"\n?", re.S)

# Every hook event Codex supports that is useful for pet moods & hops.
EVENTS = [
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "PostToolUse",
    "Stop",
    "SessionEnd",
    "Interrupt",
    "SubagentStart",
    "SubagentStop",
    "PreCompact",
    "PostCompact",
]


# ---------------------------------------------------------------------------
# hooks.json
# ---------------------------------------------------------------------------


def load_hooks():
    if not HOOKS_PATH.exists():
        return {"hooks": {}}
    raw = HOOKS_PATH.read_text(encoding="utf-8").strip()
    if not raw:
        return {"hooks": {}}
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise SystemExit(f"{HOOKS_PATH} does not contain a JSON object")
    if not isinstance(data.get("hooks"), dict):
        data["hooks"] = {}
    return data


def strip_ours(groups):
    """Return groups with any Codex Pets hook entries removed (dropping empty groups)."""
    out = []
    for group in groups:
        if not isinstance(group, dict):
            out.append(group)
            continue
        hooks = group.get("hooks")
        if not isinstance(hooks, list):
            out.append(group)
            continue
        kept = [h for h in hooks if not (isinstance(h, dict) and MARKER in str(h.get("command", "")))]
        if len(kept) == len(hooks):
            out.append(group)
        elif kept:
            new_group = dict(group)
            new_group["hooks"] = kept
            out.append(new_group)
    return out


def backup(path: Path):
    if path.exists():
        stamp = time.strftime("%Y%m%d-%H%M%S")
        dest = path.with_name(f"{path.name}.bak-codex-pets-{stamp}")
        n = 1
        while dest.exists():
            dest = path.with_name(f"{path.name}.bak-codex-pets-{stamp}-{n}")
            n += 1
        shutil.copy2(path, dest)
        print(f"backup: {dest}")


# ---------------------------------------------------------------------------
# Ask Codex for hook keys + current hashes (codex app-server -> hooks/list)
# ---------------------------------------------------------------------------


def which_codex():
    found = shutil.which("codex")
    if found:
        return found
    fallback = Path.home() / ".bun" / "bin" / "codex"
    return str(fallback) if fallback.exists() else None


def list_codex_hooks(cwd: str):
    """Return the hook entries Codex reports for this machine, or None on failure."""
    codex = which_codex()
    if not codex:
        return None
    proc = None
    try:
        proc = subprocess.Popen(
            [codex, "app-server"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            bufsize=1,
            cwd=cwd,
        )

        def send(obj):
            proc.stdin.write(json.dumps(obj) + "\n")
            proc.stdin.flush()

        def read_until(want_id, timeout=15):
            end = time.time() + timeout
            while time.time() < end:
                ready, _, _ = select.select([proc.stdout], [], [], max(0.05, min(0.5, end - time.time())))
                if not ready:
                    continue
                line = proc.stdout.readline()
                if not line:
                    return None
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                if msg.get("id") == want_id:
                    return msg
            return None

        send({"id": 1, "method": "initialize", "params": {"clientInfo": {"name": "codex-pets-installer", "version": "1.0"}}})
        if not read_until(1):
            return None
        send({"method": "initialized"})
        send({"id": 2, "method": "hooks/list", "params": {"cwds": [cwd]}})
        reply = read_until(2)
        if not reply:
            return None

        hooks = []
        seen = set()
        for block in (reply.get("result") or {}).get("data") or []:
            for hook in block.get("hooks") or []:
                if not isinstance(hook, dict):
                    continue
                if MARKER not in str(hook.get("command", "")):
                    continue
                key = hook.get("key")
                if not isinstance(key, str) or key in seen:
                    continue
                seen.add(key)
                hooks.append(hook)
        return hooks
    except Exception as exc:  # noqa: BLE001 - best effort; we print a clear fallback hint
        print(f"note: could not query codex app-server for hook hashes ({exc})")
        return None
    finally:
        if proc is not None:
            try:
                proc.kill()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# config.toml trust entries
# ---------------------------------------------------------------------------


def strip_state_section(text: str, key: str) -> str:
    """Remove an existing [hooks.state."<key>"] table so we never write duplicates."""
    header = f'[hooks.state."{key}"]'
    lines = text.splitlines(keepends=True)
    out = []
    i = 0
    while i < len(lines):
        if lines[i].strip() == header:
            i += 1
            while i < len(lines) and not lines[i].lstrip().startswith("["):
                i += 1
            continue
        out.append(lines[i])
        i += 1
    return "".join(out)


def update_trust_config(hooks, remove=False):
    """Write (or remove) the managed [hooks.state."..."] trust block in config.toml."""
    if not CONFIG_PATH.exists():
        if remove or not hooks:
            return 0
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        original = ""
    else:
        original = CONFIG_PATH.read_text(encoding="utf-8")

    text = TRUST_BLOCK_RE.sub("", original).rstrip()

    entries = []
    if not remove:
        for hook in hooks or []:
            key = hook.get("key")
            current_hash = hook.get("currentHash")
            if not isinstance(key, str) or not isinstance(current_hash, str):
                continue
            # User hooks have a plain sha256:<hex> hash. Plugin hooks use
            # "<hash>/<content hash>"; Codex Pets is a user hook, but handle
            # both defensively.
            trusted_hash, sep, content_hash = current_hash.partition("/")
            entries.append((key, trusted_hash, content_hash if sep else None))

    for key, _, _ in entries:
        text = strip_state_section(text, key).rstrip()

    if entries:
        block = ["", TRUST_BEGIN, "# Managed by codex-pets/scripts/install-hooks.py (trusts only Codex Pets' hooks)."]
        for key, trusted_hash, content_hash in entries:
            block.append(f'[hooks.state."{key}"]')
            block.append(f'trusted_hash = "{trusted_hash}"')
            if content_hash is not None:
                block.append(f'trusted_content_hash = "{content_hash}"')
            block.append("")
        block.append(TRUST_END)
        text = text + "\n".join(block) + "\n"
    elif text:
        text += "\n"

    if text != original:
        backup(CONFIG_PATH)
        CONFIG_PATH.write_text(text, encoding="utf-8")

    return len(entries)


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def main():
    uninstall = "--uninstall" in sys.argv[1:]

    if not uninstall and not HOOK_SCRIPT.exists():
        raise SystemExit(f"hook script not found: {HOOK_SCRIPT}")
    if not uninstall:
        HOOK_SCRIPT.chmod(0o755)

    data = load_hooks()
    hooks = data["hooks"]
    HOOKS_PATH.parent.mkdir(parents=True, exist_ok=True)

    before = json.dumps(data, sort_keys=True)
    if uninstall:
        for event in list(hooks.keys()):
            hooks[event] = strip_ours(hooks.get(event) or [])
            if not hooks[event]:
                del hooks[event]
    else:
        command = f'"{HOOK_SCRIPT}" || exit 0'
        for event in EVENTS:
            groups = strip_ours(hooks.get(event) or [])
            groups.append({"hooks": [{"type": "command", "command": command, "timeout": 3}]})
            hooks[event] = groups
    after = json.dumps(data, sort_keys=True)

    if after != before or not HOOKS_PATH.exists():
        backup(HOOKS_PATH)
        tmp = HOOKS_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        tmp.replace(HOOKS_PATH)

    action = "removed" if uninstall else "installed"
    print(f"codex-pets hooks {action} in {HOOKS_PATH}")
    for event in sorted(hooks.keys()):
        count = sum(len(g.get("hooks") or []) for g in hooks[event] if isinstance(g, dict))
        ours = sum(
            1
            for g in hooks[event]
            if isinstance(g, dict)
            for h in (g.get("hooks") or [])
            if isinstance(h, dict) and MARKER in str(h.get("command", ""))
        )
        if ours or uninstall:
            print(f"  {event}: {count} hook(s)" + (f" ({ours} codex-pets)" if ours else ""))

    if uninstall:
        removed = update_trust_config([], remove=True)
        print(f"trust entries removed from {CONFIG_PATH}")
        return

    # Register trust for our own hooks so Codex does not stall on "Hooks need review".
    reported = list_codex_hooks(str(ROOT))
    if reported:
        written = update_trust_config(reported)
        # Verify with Codex itself.
        check = list_codex_hooks(str(ROOT)) or []
        trusted = sum(1 for h in check if h.get("trustStatus") == "trusted")
        print(f"trust: {trusted}/{len(check)} Codex Pets hooks trusted in {CONFIG_PATH} ({written} entries written)")
        if trusted < len(check):
            bad = ", ".join(f"{h.get('eventName')}={h.get('trustStatus')}" for h in check if h.get("trustStatus") != "trusted")
            print(f"WARNING: some hooks are not trusted yet: {bad}")
            print("  Restart Codex and choose 'Trust all and continue' if it asks to review hooks.")
    else:
        print("WARNING: could not read hook hashes from `codex app-server`.")
        print("  Hooks are installed, but Codex will ask you to review/trust them once:")
        print("  open Codex and choose 'Trust all and continue' (or run /hooks in the CLI).")
        print("  Re-run this installer later to register trust automatically.")


if __name__ == "__main__":
    main()

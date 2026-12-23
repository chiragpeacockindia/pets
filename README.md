# Codex Pets 🐾

A tiny macOS overlay for **Codex Desktop** (and the Codex CLI): one of five cute
vector Pokémon wanders around your desktop and reacts to what Codex is doing.

- **Working** — Pikachu sparks, Charizard's tail flares, Greninja's water
  shuriken spins, Lucario's aura glows, Mewtwo's psychic ring orbits.
- **Waiting for you** — a bouncing `!` bubble when Codex asks for permission.
- **Done** — hearts, sparkles and a happy hop when a turn finishes.
- **Idle** — sleepy `Z`s, blinking and strolling.
- Click-through, always-on-top, transparent; one pet at a time, auto-swapping
  every 45 seconds.

Same vector artwork as the OpenCode `pets` plugin (`web/art.ts` is a direct port),
but hosted in a standalone Mac app so it works with Codex, which has no GUI
overlay plugin API.

## Install (already done on this Mac)

```bash
./install.sh              # build, install to /Applications/CodexPets.app, launch, install Codex hooks
```

or step by step:

```bash
./build.sh --run          # build + install to /Applications + launch
python3 scripts/install-hooks.py   # add hooks to ~/.codex/hooks.json and register their trust
```

Restart Codex Desktop once after installing the hooks if it was already open.
Look for the **paw icon** in the menu bar.

## Menu bar (paw icon)

- **Pause Pets / Resume Pets** — freeze or wake the pet
- **Next Pet** — switch to the next Pokémon
- **Choose Pet** — Pikachu, Charizard, Greninja, Lucario, Mewtwo
- **Test Mood** — preview Working / Waiting / Happy / Sad / Idle
- **Hide Pets / Show Pets**
- **Start at Login** — writes/removes `~/Library/LaunchAgents/com.chirag.codex-pets.plist`
- **Quit Codex Pets**

## How it works

```
Codex hook event (stdin JSON)
   └─ hooks/codex-pets-hook.sh
        └─ curl POST http://127.0.0.1:47831/hook
             └─ CodexPets.app (Swift)  ──evaluateJavaScript──▶  WKWebView (web/overlay.ts)
                  ▲                                                │
                  └──────────── state (mode/pet/paused) ──────────┘
```

- `src/main.swift` — AppKit host: transparent click-through `OverlayWindow`,
  `WKWebView`, loopback HTTP server (POSIX sockets on `127.0.0.1:47831`),
  menu-bar item, login item.
- `web/overlay.ts` — simulation + mood logic + canvas painter, ported from the
  OpenCode plugin (`init.ts`). `window.PetsBridge` is the Swift bridge.
- `web/art.ts` — the five Pokémon and all mood FX, drawn as vector ops.
- `hooks/codex-pets-hook.sh` — zero-impact hook bridge (never prints, always
  exits 0, gives up after 1s if the app is not running).
- `scripts/install-hooks.py` — idempotent installer for `~/.codex/hooks.json`
  + hook trust entries in `~/.codex/config.toml`.
- `scripts/make-icon.swift`, `build.sh` — icon generation + app bundle.

### Hook → mood mapping

| Codex hook | Pet reaction |
| --- | --- |
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`, `PostCompact` | `working`; `PreToolUse` also makes the pet hop |
| `PermissionRequest` | `waiting` (`!` bubble) |
| `Stop` | `happy` for 3.4s, then `idle` |
| `Interrupt`, `SessionEnd` | clears that session |
| `SessionStart`, `SubagentStart` | small greeting hop |
| `SubagentStop` | ignored (parent session keeps its state) |

Sessions are tracked by `session_id`; if several are active, `working` wins over
`waiting`, matching the OpenCode plugin. A `/cmd?name=mood&arg=...` test mood is
cleared by the next real hook event.

### Hook trust (important)

Codex only runs non-managed hooks whose exact definition hash it has trusted.
The installer handles this automatically: it asks `codex app-server` for
`hooks/list`, reads each Codex Pets hook's `key` and `currentHash`, and writes
`[hooks.state."<key>"] trusted_hash = "..."` entries into `~/.codex/config.toml`
inside a marked `# >>> codex-pets hook trust >>>` block. **Only Codex Pets'
hooks are trusted**; other hooks (like graft) are left untouched.

If `hooks.json` is edited later (Codex update, new hooks before ours, etc.),
re-run `python3 scripts/install-hooks.py` to refresh the trust hashes. If Codex
still asks to review hooks, choose **Trust all and continue** (or run `/hooks`
in the Codex CLI).

## Debugging

```bash
curl -s http://127.0.0.1:47831/health
curl -s http://127.0.0.1:47831/state

# simulate hooks
curl -s -H 'Content-Type: application/json' \
  -d '{"hook_event_name":"UserPromptSubmit","session_id":"demo"}' \
  http://127.0.0.1:47831/hook
curl -s -H 'Content-Type: application/json' \
  -d '{"hook_event_name":"Stop","session_id":"demo"}' \
  http://127.0.0.1:47831/hook

# menu commands over HTTP (handy for testing)
curl -s "http://127.0.0.1:47831/cmd?name=next"
curl -s "http://127.0.0.1:47831/cmd?name=pet&arg=charizard"
curl -s "http://127.0.0.1:47831/cmd?name=mood&arg=working"
curl -s "http://127.0.0.1:47831/cmd?name=togglePause"
curl -s "http://127.0.0.1:47831/cmd?name=debug"   # logs canvas/pet stats
```

Logs: `~/Library/Logs/CodexPets.log` (hook events, mode transitions, JS errors).
Check hook trust with:

```bash
python3 scripts/install-hooks.py   # prints "trust: 12/12 Codex Pets hooks trusted"
```

Uninstall hooks / trust entries:

```bash
python3 scripts/install-hooks.py --uninstall
./uninstall.sh
```

## Limitations

- The overlay covers the **primary display** only.
- Click-through is intentional (same as the OpenCode version); placement/drag
  controls are planned for the upcoming "girls" variant.
- Fan art for personal use only — don't redistribute the Pokémon characters.

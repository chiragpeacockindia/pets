#!/bin/sh
# Codex Pets hook bridge — forwards the hook's stdin JSON to the local overlay app.
# Never prints to stdout, never fails, and gives up quickly if the app is not running.
CURL=/usr/bin/curl
[ -x "$CURL" ] || exit 0
"$CURL" -s -m 1 -H 'Expect:' -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:47831/hook' >/dev/null 2>&1 || true
exit 0

#!/usr/bin/env bash
# DAST smoke runner (security-audit recommendation P3).
#
# Boots the backend in production mode against the isolated zerochat_dast
# database, runs the main PayloadsAllTheThings-style payload sweep and
# FAILS the run when a VULN-class finding appears. Complements the unit /
# integration test suite with a black-box pass against the running server.
#
# Usage (from backend/):  npm run dast:smoke
set -eu

DIR="$(cd "$(dirname "$0")" && pwd)"

# Fresh-ish state: the scripts create their own throwaway users (TS suffix).
bash "$DIR/start-server.sh"
trap 'if [ -f "$DIR/server.pid" ]; then kill "$(cat "$DIR/server.pid")" 2>/dev/null || true; rm -f "$DIR/server.pid"; fi' EXIT

node "$DIR/dast-main.mjs" | tee "$DIR/results-main.log"

# Fail on VULN findings (INFO entries are documented design decisions —
# see docs/project/security.md, риск-реестр). The verdict is parsed from
# the machine-readable JSON the sweep writes next to itself; grepping the
# human-readable log is NOT reliable (it carries ANSI glyphs).
if node -e "const r=require('$DIR/dast-results-main.json');process.exit(r.some(x=>x.status==='VULN')?1:0)"; then
  echo "[dast:smoke] OK — no VULN findings in the main sweep"
else
  echo "[dast:smoke] VULN findings detected — failing" >&2
  exit 1
fi

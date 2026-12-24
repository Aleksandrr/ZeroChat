#!/usr/bin/env bash
# DAST target launcher: zerochat backend in production mode against the
# dedicated zerochat_dast database (audit rec. P3 — smoke DAST set in CI).
#
# Usage: scripts/dast/start-server.sh [KEY=VAL overrides...]
#
# Generates FRESH random secrets on every run — the sandbox-fixed ones
# never live in git. The server binds to 127.0.0.1:3101 only.
set -eu

REPO_BACKEND="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_BACKEND"

export NODE_ENV="production"
export HOST="127.0.0.1"
export PORT="${PORT:-3101}"
# FORCED (not :-default): an injected workspace DATABASE_URL (e.g. a sqlite
# file: URL from the dev sandbox) must never leak into the DAST server —
# the sweep always runs against the isolated throwaway zerochat_dast DB.
export DATABASE_URL="${DAST_DATABASE_URL:-postgresql://postgres@127.0.0.1:5432/zerochat_dast}"
export JWT_SECRET="${JWT_SECRET:-$(openssl rand -hex 32)}"
export ENCRYPTION_KEY="${ENCRYPTION_KEY:-$(openssl rand -hex 32)}"
export HMAC_SECRET="${HMAC_SECRET:-$(openssl rand -hex 32)}"
export COOKIE_SECRET="${COOKIE_SECRET:-$(openssl rand -hex 32)}"
export ENCRYPTION_SALT="${ENCRYPTION_SALT:-$(openssl rand -hex 16)}"
export FRONTEND_URL="http://localhost:3000"
export ENABLE_METRICS="true"
export LOG_LEVEL="warn"

# Defaults for functional DAST phases; the rate-limit phase must run
# against the APP defaults (register 5/h, login 10/h, global 100/min) —
# start with DAST_RATE_LIMITS=default to skip these overrides entirely.
if [ "${DAST_RATE_LIMITS:-}" != "default" ]; then
  export RATE_LIMIT_MAX="${RATE_LIMIT_MAX:-1000}"
  export AUTH_RATE_LIMIT_MAX="${AUTH_RATE_LIMIT_MAX:-100}"
  export LOGIN_RATE_LIMIT_MAX="${LOGIN_RATE_LIMIT_MAX:-100}"
fi
# The sweep registers its own throwaway users — open registration on the
# isolated zerochat_dast DB (the invite gate stays on for real deployments).
export REGISTRATION_MODE="open"

# Optional bootstrap of the DAST database (idempotent). psql is located
# via PATH, PSQL_BIN override, or the portable dev cluster shipped in the
# workspace (pg/bin — see scripts/pg-up.sh in the outer workspace).
PSQL_BIN="${PSQL_BIN:-$(command -v psql 2>/dev/null || true)}"
if [ -z "$PSQL_BIN" ]; then
  for cand in "$REPO_BACKEND/../pg/bin/psql" "$REPO_BACKEND/../../pg/bin/psql" /usr/lib/postgresql/*/bin/psql; do
    if [ -x "$cand" ]; then PSQL_BIN="$cand"; break; fi
  done
fi
if [ -n "$PSQL_BIN" ]; then
  "$PSQL_BIN" "postgresql://postgres@127.0.0.1:5432/postgres" -tc \
    "SELECT 1 FROM pg_database WHERE datname='zerochat_dast'" | grep -q 1 ||
    "$PSQL_BIN" "postgresql://postgres@127.0.0.1:5432/postgres" -c "CREATE DATABASE zerochat_dast"
  DATABASE_URL="$DATABASE_URL" npx prisma migrate deploy --schema prisma/schema.prisma >/dev/null
else
  echo "[dast] psql not found — skipping zerochat_dast bootstrap (the DB must already exist)" >&2
fi

if [ ! -f dist/server.js ]; then
  echo "[dast] dist/server.js not found — run 'npm run build' first" >&2
  exit 1
fi

# Stop a previous DAST instance if any.
pkill -f "node dist/server.js" 2>/dev/null || true
sleep 0.5

nohup node dist/server.js > "$REPO_BACKEND/scripts/dast/server.log" 2>&1 &
echo $! > "$REPO_BACKEND/scripts/dast/server.pid"

# Wait for the health endpoint.
for i in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "[dast] server up on 127.0.0.1:${PORT} (pid $(cat "$REPO_BACKEND/scripts/dast/server.pid"))"
    exit 0
  fi
  sleep 0.5
done
echo "[dast] server failed to start — see scripts/dast/server.log" >&2
exit 1

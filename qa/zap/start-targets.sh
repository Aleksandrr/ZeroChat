#!/bin/bash
# =============================================================================
# start-targets.sh — поднимает цели DAST-скана (iter66, версионируемая замена
# утраченных временных скриптов iter65).
#
# Цели:
#   - backend  :3101  (dist/server.js, REGISTRATION_MODE=open, тестовые секреты)
#   - frontend :4173  (vite preview прод-сборки; /api и /ws проксируются на :3101)
#
# Особенность сандбокса: фоновые процессы, запущенные обычным setsid/nohup,
# убиваются между tool-call'ами — выживает double-fork ( subshell & ).
# Идемпотентен: живые цели не перезапускает.
#
# Запуск: bash qa/zap/start-targets.sh
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$ROOT/qa/zap/out"
mkdir -p "$OUT"

BE_PORT=3101
FE_PORT=4173
BE_URL="http://127.0.0.1:$BE_PORT"
FE_URL="http://127.0.0.1:$FE_PORT"

log() { printf '[start-targets] %s\n' "$*"; }

alive() { curl -s -o /dev/null --max-time 3 "$1"; }

# --- 0. Postgres ---------------------------------------------------------------
# Portable PG probe: system pg_isready or the sandbox cluster's own binary.
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG_READY_BIN="$(command -v pg_isready 2>/dev/null || echo "$REPO_ROOT/pg/bin/pg_isready")"
if ! "$PG_READY_BIN" -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
  if [ -x "$REPO_ROOT/pg/bin/pg_ctl" ]; then
    log "поднимаю Postgres (pg-up)…"
    # Sandbox helper location (workspace restructure 2026-12-22: the helper
    # lives outside the repo tree — override via PG_UP for other layouts).
    bash "${PG_UP:-$REPO_ROOT/scripts/pg-up.sh}" >/dev/null 2>&1 || {
      echo "[start-targets] pg-bootstrap нужен (см. окружение)" >&2
      exit 1
    }
  else
    echo "[start-targets] НЕТ Postgres — запусти scripts/pg-bootstrap.sh" >&2
    exit 1
  fi
fi
log "Postgres: ок"

# --- 1. Тестовые секреты (генерируются один раз, лежат в qa/zap/out) -----------
ENVF="$OUT/dast-server.env"
if [ ! -f "$ENVF" ]; then
  {
    echo "JWT_SECRET=$(openssl rand -hex 32)"
    echo "ENCRYPTION_KEY=$(openssl rand -hex 32)"
    echo "HMAC_SECRET=$(openssl rand -hex 32)"
    echo "COOKIE_SECRET=$(openssl rand -hex 32)"
    echo "ENCRYPTION_SALT=$(openssl rand -hex 16)"
  } > "$ENVF"
  chmod 600 "$ENVF"
  log "сгенерированы тестовые секреты: $ENVF"
fi

# --- 2. Backend :3101 ------------------------------------------------------------
if alive "$BE_URL/api/health"; then
  log "backend :$BE_PORT уже жив"
else
  log "стартую backend :$BE_PORT…"
  (
    cd "$ROOT/backend"
    # shellcheck disable=SC1090
    (
      set -a; . "$ENVF"; set +a
      export DATABASE_URL="postgresql://postgres@127.0.0.1:5432/zerochat_live"
      export PORT="$BE_PORT"
      export REGISTRATION_MODE=open
      export NODE_ENV=test
      exec node dist/server.js
    ) > "$OUT/backend.log" 2>&1 &
  )
  for i in $(seq 1 40); do
    alive "$BE_URL/api/health" && break
    sleep 1
  done
  alive "$BE_URL/api/health" || { echo "[start-targets] backend НЕ поднялся, см. $OUT/backend.log" >&2; exit 1; }
  log "backend :$BE_PORT жив"
fi

# --- 3. Frontend preview :4173 ----------------------------------------------------
if alive "$FE_URL"; then
  log "preview :$FE_PORT уже жив"
else
  log "стартую vite preview :$FE_PORT…"
  (
    cd "$ROOT/frontend"
    (
      export VITE_PROXY_TARGET="$BE_URL"
      exec node node_modules/vite/bin/vite.js preview --port "$FE_PORT" --strictPort --host 127.0.0.1
    ) > "$OUT/preview.log" 2>&1 &
  )
  for i in $(seq 1 40); do
    alive "$FE_URL" && break
    sleep 1
  done
  alive "$FE_URL" || { echo "[start-targets] preview НЕ поднялся, см. $OUT/preview.log" >&2; exit 1; }
  log "preview :$FE_PORT жив"
fi

log "ГОТОВО: backend=$BE_URL frontend=$FE_URL"

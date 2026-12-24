#!/usr/bin/env bash
# smoke.sh — критический путь живой сборки (ворота §2.2 #4).
# Поднимает скомпилированный backend (dist/server.js) на изолированном порту
# с тестовым окружением и проверяет: health, invite-режим по умолчанию,
# гейт инвайт-кода, CSRF-гейт с диагностикой. БД не мутируется (все проверки
# ожидают отказ до записи).
# Использование: bash scripts/smoke.sh   (из корня проекта; требует собранный
# backend/dist и живой PostgreSQL из backend/.env / DATABASE_URL)
set -eu
cd "$(dirname "$0")/.."

PORT=3999
BASE="http://127.0.0.1:$PORT"
TMP=$(mktemp)
trap 'kill "$SRV_PID" 2>/dev/null || true; rm -f "$TMP"' EXIT

# --- тестовое окружение (5 секретов fail-fast + режимы) ---
# SMOKE_DATABASE_URL: осознанное переопределение БД гейта. НЕ используем
# ${DATABASE_URL:-...}: в окружении сессии может жить посторонний
# DATABASE_URL платформы (например, PGlite file:custom.db) — гейт
# должен быть детерминированным (инцидент 2026-09-20).
export DATABASE_URL="${SMOKE_DATABASE_URL:-postgresql://postgres@127.0.0.1:5432/zerochat_test}"
export JWT_SECRET="smoke-test-secret-0123456789abcdef0123456789abcdef"
export ENCRYPTION_KEY="smoke-test-secret-0123456789abcdef0123456789abcdef"
export HMAC_SECRET="smoke-test-secret-0123456789abcdef0123456789abcdef"
export COOKIE_SECRET="smoke-test-secret-0123456789abcdef0123456789abcdef"
export ENCRYPTION_SALT="0123456789abcdef0123456789abcdef"
export FRONTEND_URL="http://localhost:5173"
export REGISTRATION_MODE="invite"
export REGISTRATION_INVITE_CODE="SMOKE-TEST-CODE"
export PORT

[[ -f backend/dist/server.js ]] || { echo "FAIL: backend/dist/server.js не собран (npm run build)"; exit 1; }

node backend/dist/server.js >"$TMP" 2>&1 &
SRV_PID=$!

# ждём готовности (до 15 с)
for i in $(seq 1 30); do
  curl -sf "$BASE/api/health" >/dev/null 2>&1 && break
  kill -0 "$SRV_PID" 2>/dev/null || { echo "FAIL: сервер упал при старте"; cat "$TMP"; exit 1; }
  sleep 0.5
done

PASS=0; FAIL=0
check() { # name expected_subj actual
  if [[ "$3" == *"$2"* ]]; then PASS=$((PASS+1)); echo "ok   $1"; else
    FAIL=$((FAIL+1)); echo "FAIL $1 — ожидалось '$2', получено: ${3:0:200}"; fi
}

# 1. health и cors.origins
H=$(curl -s "$BASE/api/health")
check "health отвечает" '"status"' "$H"
check "health отдаёт cors.origins" 'cors' "$H"

# 2. режим регистрации — invite по умолчанию
RS=$(curl -s "$BASE/api/auth/registration-status")
check "registration-status = invite" '"invite"' "$RS"

# 3. регистрация без кода → 403 INVITE_REQUIRED (гейт до валидации)
C1=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/register" \
  -H 'Content-Type: application/json' -H "Origin: $FRONTEND_URL" \
  -d '{"username":"smoke_user","password":"Password!123","displayName":"Smoke"}')
check "регистрация без кода = 403" '403' "$C1"
B1=$(curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -H "Origin: $FRONTEND_URL" -d '{"username":"smoke_user","password":"Password!123"}')
check "тело ошибки содержит INVITE" 'INVITE' "$B1"

# 4. неверный код → 403
C2=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/register" \
  -H 'Content-Type: application/json' -H "Origin: $FRONTEND_URL" \
  -d '{"username":"smoke_user","password":"Password!123","inviteCode":"WRONG-CODE"}')
check "неверный инвайт-код = 403" '403' "$C2"

# 5. CSRF: чужой Origin → 403 с диагностикой
C3=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' -H 'Origin: http://evil.example' \
  -d '{"username":"smoke_user","password":"Password!123"}')
check "чужой origin = 403" '403' "$C3"
B3=$(curl -s -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' \
  -H 'Origin: http://evil.example' -d '{"username":"smoke_user","password":"x"}')
check "403 самоописывающийся (receivedOrigin)" 'receivedOrigin' "$B3"

echo "----"
echo "smoke: $PASS ok, $FAIL fail"
(( FAIL == 0 )) || { cat "$TMP" | tail -5; exit 1; }

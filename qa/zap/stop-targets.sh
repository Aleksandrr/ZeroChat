#!/bin/bash
# =============================================================================
# stop-targets.sh — гасит цели DAST-скана, поднятые start-targets.sh.
# Нужно перед прогоном систем-тестов бэкенда: tests/helpers/server.ts
# сам стартует сервер на :3101 и падает, если порт занят.
#
# Запуск: bash qa/zap/stop-targets.sh
# =============================================================================
set -uo pipefail

log() { printf '[stop-targets] %s\n' "$*"; }

stopped=0
# backend (node dist/server.js с PORT=3101) и vite preview (:4173)
for pat in "node dist/server.js" "vite.js preview"; do
  pids=$(pgrep -f "$pat" 2>/dev/null || true)
  for pid in $pids; do
    if kill "$pid" 2>/dev/null; then
      log "остановлен $pat (pid $pid)"
      stopped=$((stopped + 1))
    fi
  done
done

# Порт свободен?
sleep 1
for port in 3101 4173; do
  if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$port/"; then
    log "ВНИМАНИЕ: :$port всё ещё отвечает — проверь процессы вручную"
  else
    log ":$port свободен"
  fi
done

log "готово (остановлено процессов: $stopped)"

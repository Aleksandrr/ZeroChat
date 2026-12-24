#!/usr/bin/env bash
# =============================================================================
# mutation-run.sh — мутационное тестирование крипто-критичных модулей
# (RULES.md, Приложение Д — mutator; Stryker 10.x, vitest-runner).
#
# Запуск:  bash scripts/ub/mutation-run.sh [--no-ratchet]
#   backend:   crypto-ядро + сервисы ключей (10 модулей, ~3 мин)
#   frontend:  lib/signal крипто-ядро (10 модулей, ~9 мин)
#
# Что делает:
#   1. Прогоняет Stryker в backend/ и frontend/ с их
#      stryker.mutation.conf.json (скоуп модулей) и vitest.mutation.config.ts
#      (только быстрые безопасные тесты: чистые unit + vi.mock; интеграционные
#      файлы на реальных БД и сьюты со спавном серверов исключены — параллельные
#      воркеры Stryker ломали бы друг другу фиксированные БД/порты).
#   2. Копирует JSON-отчёты в scripts/ub/reports/mutation/{backend,frontend}.json
#   3. Сверяет "covered score" с базлайном scripts/ub/baselines/mutation.json:
#      рэтчет — ТОЛЬКО ВВЕРХ (ухудшение — красный; послабление — L3).
#      Covered score = (killed+timeout)/(killed+timeout+survived) — доля
#      убитых среди мутантов, покрытых хотя бы одним тестом. "no cov" не
#      штрафует (модули с DB/wasm-обвязкой покрыты интеграцией/E2E вне
#      быстрого скоупа — их очередь в реестре плана 007).
#   4. Печатает сводку по файлам.
#
# Обновление базлайна после осознанного улучшения: занести новые значения
# в scripts/ub/baselines/mutation.json руками с пометкой итерации.
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/../.."

REPORTS=scripts/ub/reports/mutation
BASELINE=scripts/ub/baselines/mutation.json
RATCHET=1
[ "${1:-}" = "--no-ratchet" ] && RATCHET=0

mkdir -p "$REPORTS"

run_target() {
  local dir="$1"   # backend | frontend
  local name="$2"  # бейдж для лога
  echo "=== [$name] Stryker run ==="
  (cd "$dir" && rm -rf reports/mutation && npx stryker run stryker.mutation.conf.json >/dev/null 2>&1)
  cp "$dir/reports/mutation/mutation.json" "$REPORTS/$dir.json"
  echo "отчёт: $REPORTS/$dir.json"
}

summarize_and_check() {
  local target="$1"
  node scripts/ub/mutation-summarize.mjs "$REPORTS/$target.json" "$BASELINE" "$target" "$RATCHET"
}

run_target backend "backend · крипто-ядро + сервисы ключей"
run_target frontend "frontend · lib/signal крипто-ядро"

echo
echo "=== Сводка и рэтчет ==="
FAIL=0
summarize_and_check backend || FAIL=1
summarize_and_check frontend || FAIL=1

if [ "$FAIL" = "1" ]; then
  echo "ГЕЙТ КРАСНЫЙ: мутационный скор ниже базлайна (Прил. Д). Осознанное послабление — L3." >&2
  exit 1
fi
echo "мутационный рэтчет: OK"

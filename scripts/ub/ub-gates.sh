#!/usr/bin/env bash
# =============================================================================
# ub-gates.sh — детерминированные ворота ub-mode (RULES.md, Приложение Д).
#
#   complexity   crapper-эквивалент: цикломатическая сложность функций
#                (zero-dep, TypeScript API); рэтчет от базлайна
#   duplication  dryer-эквивалент: jscpd, доля структурных клонов;
#                рэтчет от базлайна
#   coverage     (--full) «cover the uncovered»: худшие файлы по покрытию
#                из прогонa vitest --coverage (тесты итерации и так гоняются)
#
# Запуск:  bash scripts/ub/ub-gates.sh          — complexity + duplication (секунды)
#          bash scripts/ub/ub-gates.sh --full   — + сводка покрытия (прогон тестов;
#                                                 бэкенду нужен живой PG)
#
# Базлайны: scripts/ub/baselines/{complexity,duplication}.json — расти могут
# только вниз (ужесточение L1, послабление L3). Отчёты: scripts/ub/reports/.
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/../.."

JSCPD_VERSION=5.4.2          # пин: воспроизводимость без devDep (§4)
MAX_COMPLEXITY=10            # долг (отчётный порог): выше — кандидат на разбиение
BASELINES=scripts/ub/baselines
REPORTS=scripts/ub/reports
FULL=0
[ "${1:-}" = "--full" ] && FULL=1

mkdir -p "$REPORTS"

# --- 1. complexity: рэтчет «не хуже базлайна», долг > MAX_COMPLEXITY ----------
RATCHET=$(node -p "require('./$BASELINES/complexity.json').maxComplexity")
node scripts/ub/complexity-report.mjs \
  --max "$MAX_COMPLEXITY" --fail-over "$RATCHET" \
  --json "$REPORTS/complexity.json" frontend/src backend/src

# --- 2. duplication: jscpd, доля клонов ≤ базлайна ----------------------------
DUP_BASE=$(node -p "require('./$BASELINES/duplication.json').duplicationPercent")
rm -rf "$REPORTS/jscpd"
# jscpd 5.x: репортеры json+silent (jsonFull убран в 5-й мажорной)
npx --yes "jscpd@$JSCPD_VERSION" frontend/src backend/src \
  --min-tokens 70 \
  --ignore "**/*.test.*,**/*.spec.*,**/*.d.ts,**/__tests__/**,**/generated/**,**/vite-env.ts" \
  --reporters json,silent \
  --output "$REPORTS/jscpd" >/dev/null 2>&1

DUP_NOW=$(node -e "
  const r = require('./$REPORTS/jscpd/jscpd-report.json');
  process.stdout.write(String(+r.statistics.total.percentage.toFixed(2)));
")
echo "duplication: ${DUP_NOW}% (базлайн ${DUP_BASE}%)"
if node -e "process.exit(Number('$DUP_NOW') > Number('$DUP_BASE') ? 1 : 0)"; then
  echo "duplication-рэтчет: OK"
else
  echo "ГЕЙТ КРАСНЫЙ: дубликация ${DUP_NOW}% > базлайна ${DUP_BASE}% (Прил. Д)" >&2
  exit 1
fi

# --- 3. coverage (--full): худшие файлы, рост дыр против базлайна ---------------
if [ "$FULL" = "1" ]; then
  echo ""
  echo "coverage: прогон тестов с --coverage (frontend, потом backend)…"
  ( cd frontend && npx vitest run --coverage --coverage.reporter=json-summary --coverage.reporter=text-summary )
  if ( cd backend && npx vitest run --coverage --coverage.reporter=json-summary --coverage.reporter=text-summary ); then
    echo "(бэкенд-coverage прошёл)"
  else
    echo "ВАЖНО: бэкенд-coverage не прошёл — PG жив? (pg-bootstrap.sh)" >&2
    exit 1
  fi
  node scripts/ub/coverage-worst.mjs frontend/coverage backend/coverage || true
fi

echo ""
echo "ub-gates: зелёные ✅"

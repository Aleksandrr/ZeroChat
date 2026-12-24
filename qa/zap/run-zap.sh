#!/bin/bash
# =============================================================================
# run-zap.sh — прогоняет ZAP Automation Framework по сгенерированному плану.
#
# ZAP ищется в $ZAP_HOME, затем в /tmp/my-project/tools/ZAP_2.17.0
# (установка: скачать ZAP_2.17.0_Linux.tar.gz с zaproxy.org и распаковать
#  в /tmp/my-project/tools/ — Java 21 уже в системе).
#
# Запуск: bash qa/zap/run-zap.sh [title]
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$ROOT/qa/zap/out"
TITLE="${1:-ZeroChat ZAP scan (iter66)}"

ZAP_HOME="${ZAP_HOME:-}"
if [ -z "$ZAP_HOME" ]; then
  for c in /tmp/my-project/tools/ZAP_2.17.0 "$HOME/tools/ZAP_2.17.0"; do
    [ -x "$c/zap.sh" ] && ZAP_HOME="$c" && break
  done
fi
if [ -z "$ZAP_HOME" ] || [ ! -x "$ZAP_HOME/zap.sh" ]; then
  echo "[run-zap] ZAP не найден. Установи: curl -L https://github.com/zaproxy/zaproxy/releases/download/v2.17.0/ZAP_2.17.0_Linux.tar.gz | tar -xz -C /tmp/my-project/tools/" >&2
  exit 1
fi

PLAN="$OUT/zap-plan.yaml"
[ -f "$PLAN" ] || { echo "[run-zap] нет $PLAN — запусти node qa/zap/gen-plan.mjs" >&2; exit 1; }

command -v java >/dev/null || { echo "[run-zap] нет java" >&2; exit 1; }

echo "[run-zap] запускаю ZAP ($ZAP_HOME), план: $PLAN"
# Автономный прогон Automation Framework: -cmd (без UI) + -autorun <plan.yaml>.
# Порт прокси фиксируем (8091, вне диапазона целей), отдельный -dir для кэша
# аддонов между прогонами. Проверка плана без запуска: -autocheck <plan>.
mkdir -p "$OUT/zap-home"
cd "$ZAP_HOME"
./zap.sh -cmd \
  -host 127.0.0.1 -port 8091 \
  -dir "$OUT/zap-home" \
  -autorun "$PLAN" 2>&1 | tail -80

echo "[run-zap] отчёты: $OUT/zap-scan-{html,md,sarif,json}*"

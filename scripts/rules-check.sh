#!/usr/bin/env bash
# rules-check.sh — автоматический чек соответствия RULES.md (v1.4.0).
# Назначение: быстрые статические проверки карты правил; запускать на каждой
# итерации (§2.2) и перед релизом. Динамические ворота (тесты, сборка, audit,
# smoke, DAST) скрипт не дублирует — см. ворота качества.
# Использование: bash scripts/rules-check.sh   (из корня проекта)
# Выход: 0 — критичных нарушений нет; 1 — есть FAIL.
set -u
cd "$(dirname "$0")/.."

FAIL=0; WARN=0
section() { printf '\n== %s ==\n' "$1"; }
fail()    { FAIL=$((FAIL+1));  printf 'FAIL  %-8s %s\n' "$1" "$2"; }
warn()    { WARN=$((WARN+1));  printf 'WARN  %-8s %s\n' "$1" "$2"; }
ok()      {                    printf 'OK    %-8s %s\n' "$1" "$2"; }
info()    {                    printf 'INFO  %-8s %s\n' "$1" "$2"; }

# --- §5.1: карта документации ---
section '§5.1 карта docs'
for p in RULES.md worklog.md docs/README.md docs/tz.md docs/lib docs/project docs/plans; do
  if [[ -e "$p" ]]; then ok present "$p"; else fail present "$p отсутствует"; fi
done

# --- §1.11: гигиена файлов (<= 500 строк) ---
section '§1.11 файлы <= 500 строк'
while IFS= read -r -d '' f; do
  lines=$(wc -l < "$f")
  if (( lines > 500 )); then warn 1.11 "$f — $lines строк"; fi
done < <(find backend/src frontend/src -type f \( -name '*.ts' -o -name '*.tsx' \) \
  ! -name '*.gen.ts' ! -name 'routeTree.gen.ts' ! -name 'lamejs.d.ts' -print0 2>/dev/null)
info 1.11 "проверено файлов: $(find backend/src frontend/src -type f \( -name '*.ts' -o -name '*.tsx' \) ! -name '*.gen.ts' ! -name 'routeTree.gen.ts' ! -name 'lamejs.d.ts' 2>/dev/null | wc -l)"

# --- §3.1/3.6 + прил. А: any и подавление ошибок типов ---
section '§3.1/3.6/прил.А any и подавления'
ANY_HITS=$(grep -rnE '(:|\() any\b|<any[,>]|as any\b' backend/src frontend/src \
  --include='*.ts' --include='*.tsx' 2>/dev/null | grep -v '.gen.ts' \
  | grep -vE ':[0-9]+:\s*(//|\*|/\*)' | wc -l)
if (( ANY_HITS == 0 )); then ok 3.1 "явных any не найдено"; else fail 3.1 "употреблений any: $ANY_HITS"; fi
TSNOCHECK=$(grep -rn '@ts-nocheck' backend/src frontend/src --include='*.ts' --include='*.tsx' 2>/dev/null | grep -v '.gen.ts' | grep -vE ':[0-9]+:\s*(//|\*|/\*)' | wc -l)
if (( TSNOCHECK == 0 )); then ok 3.6 '@ts-nocheck отсутствует'; else fail 3.6 "@ts-nocheck: $TSNOCHECK (файловое подавление типов)"; fi
TSIGNORE=$(grep -rn '@ts-ignore' backend/src frontend/src --include='*.ts' --include='*.tsx' 2>/dev/null | wc -l)
if (( TSIGNORE == 0 )); then ok 3.6 '@ts-ignore отсутствует'; else fail 3.6 "@ts-ignore: $TSIGNORE"; fi
TSEE=$(grep -rn '@ts-expect-error' backend/src frontend/src --include='*.ts' --include='*.tsx' 2>/dev/null | wc -l)
if (( TSEE == 0 )); then ok 3.6 '@ts-expect-error отсутствует'; else info 3.6 "@ts-expect-error: $TSEE (проверить комментарий+код ошибки)"; fi

# --- §3.2 + прил. А: strict-флаги tsconfig ---
section '§3.2/прил.А strict-флаги tsconfig'
for side in backend frontend; do
  cfg="$side/tsconfig.json"
  [[ -e "$cfg" ]] || { fail 3.2 "$cfg не найден"; continue; }
  for flag in '"strict": *true' '"noUncheckedIndexedAccess": *true' \
              '"exactOptionalPropertyTypes": *true' '"noFallthroughCasesInSwitch": *true'; do
    if grep -qE "$flag" "$cfg"; then ok 3.2 "$side: $flag"; else warn 3.2 "$side: нет $flag"; fi
  done
done

# --- §4.3: lock-файлы ---
section '§4.3 lock-файлы'
for side in backend frontend; do
  if [[ -f "$side/package-lock.json" ]]; then
    if git ls-files --error-unmatch "$side/package-lock.json" >/dev/null 2>&1; then
      ok 4.3 "$side/package-lock.json закоммичен"
    else fail 4.3 "$side/package-lock.json не в git"; fi
  else fail 4.3 "$side/package-lock.json отсутствует"; fi
done

# --- §7.4/§8.4: секреты и мусор не трекаются ---
section '§7.4/§8.4 трекание секретов и мусора'
ENVS=$(git ls-files | grep -E '(^|/)\.env$' | head -3)
if [[ -z "$ENVS" ]]; then ok 7.4 '.env не трекается'; else fail 7.4 "трекается: $ENVS"; fi
JUNK=$(git ls-files | grep -cE 'node_modules/|(^|/)dist/' || true)
if (( JUNK == 0 )); then ok 8.4 'node_modules/dist не трекаются'; else fail 8.4 "трекается мусор: $JUNK файлов"; fi
if bash scripts/check-secrets.sh >/dev/null 2>&1; then ok 7.4 'check-secrets.sh чисто'; else fail 7.4 'check-secrets.sh нашёл проблемы'; fi

# --- §7.5: контейнеры ---
section '§7.5 docker-файлы'
for d in Dockerfile.backend Dockerfile.frontend; do
  if [[ -f "$d" ]]; then
    grep -qiE '^USER [^r]' "$d" && ok 7.5 "$d: non-root USER" || warn 7.5 "$d: нет non-root USER"
    grep -qi 'HEALTHCHECK' "$d" && ok 7.5 "$d: HEALTHCHECK" || warn 7.5 "$d: нет HEALTHCHECK"
    (( $(grep -c '^FROM' "$d") > 1 )) && ok 7.5 "$d: multi-stage" || warn 7.5 "$d: не multi-stage"
  fi
done

# --- §11.1: версионирование ---
section '§11.1 VERSION'
if [[ -f VERSION ]]; then ok 11.1 "VERSION = $(cat VERSION)"; else warn 11.1 'файл VERSION отсутствует'; fi

# --- итог ---
printf '\n== ИТОГ ==\nFAIL: %d · WARN: %d\n' "$FAIL" "$WARN"
(( FAIL == 0 )) || exit 1
exit 0

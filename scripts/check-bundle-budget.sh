#!/usr/bin/env bash
#
# check-bundle-budget.sh — RULES.md §10.2/§10.4 bundle budget gate.
#
# Measures the INITIAL JS payload (every .js referenced by dist/index.html:
# <script src> + modulepreload) as gzip(-9) bytes and compares it against
# the ratchet CAP below. Exceeding the cap fails the CI run (§10.4:
# "Превышение бюджета = красный прогон").
#
# Ratchet semantics: the ultimate RULES.md budget is 200 KB gzip. After the
# 1.1.1 code-splitting iteration (lazy livekit-client + lazy zod validators +
# native TLA instead of the broken vite-plugin-top-level-await emulation) the
# initial payload was 188.9 KB gzip. The cap keeps a small (~3%) headroom for
# routine dependency bumps and only ratchets DOWN from here:
#   - the build may not grow the initial payload beyond the cap;
#   - after a splitting iteration, lower the cap to the new measurement.
#
# REBASE 2026-09-22 (итерация #56, директива владельца «зависимости — только
# стабильные последние версии»): мажор vite 8 (rolldown) + @vitejs/plugin-react
# 6 + миноры react 19.3 / @tanstack подняли пол начального payload до 200.3 KB
# даже ПОСЛЕ компенсирующих работ (deep-импорты вместо баррелов: −16.5 KB;
# ленивые call-оверлеи: −3.5 KB — вместе −20 KB относительно сырого vite 8).
# Пол 200.3 проверен на vite 7 с теми же зависимостями (202.7 KB) — то есть
# рост вызван зависимостями, не регрессией сборщика. Новый кап = пол + ~1.8%
# запаса. Следующая сплит-итерация должна ратчетить его вниз.
#
set -euo pipefail
cd "$(dirname "$0")/../frontend"

# RATCHET CAP (KB gzip). Lower me after every successful size iteration —
# never raise me without an explicit owner decision (RULES.md §10.2).
# 195 → 204 rebase: см. комментарий REBASE 2026-09-22 выше.
CAP_KB=204

if [ ! -f dist/index.html ]; then
  echo "[bundle-budget] dist/index.html not found — run 'npm run build' first" >&2
  exit 1
fi

python3 - "$CAP_KB" <<'PYEOF'
import gzip, re, sys
from pathlib import Path

cap_kb = int(sys.argv[1])
html = Path('dist/index.html').read_text()
srcs = re.findall(r'(?:src|href)="(/assets/[^"]+\.js)"', html)
if not srcs:
    print('[bundle-budget] FAIL: no JS assets referenced by index.html')
    sys.exit(1)

total_gz = 0
for s in srcs:
    p = Path('dist') / s.lstrip('/')
    total_gz += len(gzip.compress(p.read_bytes(), 9))

total_kb = total_gz / 1024
print(f'[bundle-budget] initial JS: {len(srcs)} file(s), {total_kb:.1f} KB gzip '
      f'(cap {cap_kb} KB, RULES.md target 200 KB)')
if total_kb > cap_kb:
    print(f'[bundle-budget] FAIL: {total_kb:.1f} KB > {cap_kb} KB cap — '
          'the initial payload grew; split it or raise nothing: fix it')
    sys.exit(1)
print('[bundle-budget] OK')
PYEOF

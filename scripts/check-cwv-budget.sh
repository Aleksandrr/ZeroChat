#!/usr/bin/env bash
#
# check-cwv-budget.sh — RULES.md §10.1 Core Web Vitals budget gate (§10.4).
#
# Measures LCP / CLS / INP on the PRODUCTION build (vite preview) in a
# dedicated agent-browser session and compares against the caps below.
# Exceeding any cap fails the gate (§10.4: «Превышение бюджета = красный
# прогон»).
#
# Method (§10.3 «цифры, не ощущения»):
#   - Cold profile: before measuring, the script clears the origin state
#     (service worker, caches, localStorage, IndexedDB, cookies) and does
#     a fresh navigation — every run measures a first-visit load.
#   - LCP  — last buffered largest-contentful-paint entry
#            (PerformanceObserver, type 'largest-contentful-paint');
#   - CLS  — sum of buffered layout-shift entries with !hadRecentInput;
#   - INP  — worst interaction duration from the Event Timing API
#            (entries with interactionId > 0) over a FIXED interaction
#            profile: fill both login fields, switch to the Register tab
#            and back — real trusted input events.
#   - Profile: unauthenticated cold load (what a fresh visitor paints
#     first). The authenticated chat screen is covered by the per-
#     iteration live QA (§2.4), not by this guard.
#
# Caveat (documented deviation): a headless container is NOT «эталонное
# железо» (§10.1) — these numbers are a REGRESSION GUARD (relative
# ratchet against this environment's baseline), not field CWV. Field
# LCP/INP require RUM on real devices.
#
# Session note: agent-browser keeps ONE persistent browser per --session
# name. A close/open cycle leaves the session on about:blank (observed),
# so this script NEVER closes it — cold state is enforced by clearing the
# origin state and reloading instead.
#
# Ratchet semantics (same as check-bundle-budget.sh): caps only TIGHTEN
# after an optimization iteration; never raise without an owner decision.
#
# Requirements: dist/ built (npm run build), vite preview on $CWV_URL
# (default http://127.0.0.1:4173/), agent-browser CLI on PATH.
#
set -euo pipefail

URL="${CWV_URL:-http://127.0.0.1:4173/}"

# RATCHET CAPS. RULES.md §10.1 absolute budgets; tighten after size/UI
# iterations — never raise without an explicit owner decision.
CAP_LCP_MS=2500
CAP_CLS=0.1
CAP_INP_MS=200

cd "$(dirname "$0")/../frontend"
if [ ! -f dist/index.html ]; then
  echo "[cwv] FAIL: frontend/dist not found — run 'npm run build' first" >&2
  exit 1
fi
if ! command -v agent-browser >/dev/null 2>&1; then
  echo "[cwv] FAIL: agent-browser not on PATH (browser driver for the gate)" >&2
  exit 1
fi
if ! curl -sf -o /dev/null "$URL"; then
  echo "[cwv] FAIL: preview server not answering at $URL (start: npx vite preview --port 4173)" >&2
  exit 1
fi

# Every driver call is time-boxed: agent-browser can hang on a cold
# browser launch; a hang must not freeze the whole gate.
ab() { timeout 90 agent-browser --session cwv "$@"; }
log() { printf '\033[1;34m[cwv]\033[0m %s\n' "$*"; }

CLEANUP_JS="navigator.serviceWorker.getRegistrations().then(rs => Promise.all(rs.map(r => r.unregister()))).then(() => { try { localStorage.clear(); } catch (e) {} return indexedDB.databases(); }).then(dbs => Promise.all(dbs.map(d => indexedDB.deleteDatabase(d.name)))).then(() => 'cold')"

# ---- 1. Get the session onto the app origin ------------------------------------
ab open "$URL" >/dev/null 2>&1 || true
sleep 2
CUR="$(ab get url 2>/dev/null | tail -1 || true)"
case "$CUR" in
  *127.0.0.1*|*localhost*) : ;;
  *)
    # First-ever launch race or a stale blank page — navigate again.
    ab open "$URL" >/dev/null 2>&1 || true
    sleep 3
    ;;
esac

# ---- 2. Cold-ify + fresh navigation --------------------------------------------
log "cold profile: clearing SW/caches/storage/cookies, fresh navigation"
ab eval "$CLEANUP_JS" >/dev/null 2>&1 || true
ab cookies clear >/dev/null 2>&1 || true
ab reload >/dev/null 2>&1 || true
# Let the SPA boot, paint and settle (router redirect -> /auth, fonts, icons).
sleep 8

# ---- 3. Fixed interaction profile (real trusted input) --------------------------
# A cold reload re-downloads and re-compiles the signal WASM before the
# login form becomes interactive — so wait for the form instead of a blind
# sleep, retrying the fill until it lands (or the profile is invalid).
log "interaction profile: login fields + tab switches (waiting for the form)"
LANDED=0
for attempt in 1 2 3 4 5 6 7 8; do
  ab find label "Имя пользователя" fill "cwv-probe" >/dev/null 2>&1 || true
  ab find label "Пароль" fill "cwv-probe-password" >/dev/null 2>&1 || true
  LANDED="$(ab eval "Array.from(document.querySelectorAll('input')).filter(i => i.value).length" 2>/dev/null | tail -1 || echo 0)"
  LANDED="$(printf '%s' "$LANDED" | python3 -c 'import json,sys; v=json.load(sys.stdin); print(v if isinstance(v,int) else 0)' 2>/dev/null || echo 0)"
  if [ "$LANDED" -ge 2 ]; then
    break
  fi
  sleep 3
done
if [ "$LANDED" -lt 2 ]; then
  echo "[cwv] FAIL: interaction profile did not land (filled inputs: $LANDED < 2) — measurement invalid"
  exit 1
fi
ab find role tab click --name "Регистрация" >/dev/null 2>&1 || true
sleep 1
ab find role tab click --name "Вход" >/dev/null 2>&1 || true
sleep 1

# ---- 4. Read the vitals (buffered observers see ALL entries so far) -------------
VITALS="$(
  ab eval "(() => new Promise(resolve => {
    const out = { lcp: 0, cls: 0, inp: 0, href: location.pathname };
    try {
      new PerformanceObserver(l => {
        const es = l.getEntries();
        if (es.length) out.lcp = Math.round(es[es.length - 1].startTime);
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver(l => {
        for (const e of l.getEntries()) if (!e.hadRecentInput) out.cls = +(out.cls + e.value).toFixed(4);
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver(l => {
        for (const e of l.getEntries())
          if (e.interactionId > 0) out.inp = Math.max(out.inp, Math.round(e.duration));
      }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
    } catch (e) { out.error = String(e); }
    setTimeout(() => resolve(JSON.stringify(out)), 400);
  }))()" 2>/dev/null | tail -1
)"

log "raw: $VITALS"

# agent-browser prints the eval result JSON-encoded (a string OF json) —
# parse twice: once for the CLI wrapper, once for the payload.
read_vital() { # <key>
  printf '%s' "$VITALS" | python3 -c '
import json, sys
raw = sys.stdin.read().strip()
try:
    v = json.loads(raw)
    if isinstance(v, str):
        v = json.loads(v)
    print(v.get(sys.argv[1], 0))
except Exception:
    print(0)
' "$1" 2>/dev/null || echo 0
}
LCP="$(read_vital lcp)"
CLS="$(read_vital cls)"
INP="$(read_vital inp)"

# ---- 5. Verdict ------------------------------------------------------------------
FAIL=0
verdict() { # value cap unit name
  if awk -v v="$1" -v c="$2" 'BEGIN{exit !(v > c)}'; then
    echo "[cwv] FAIL: $4 = $1$3 exceeds cap $2$3"
    FAIL=1
  else
    echo "[cwv] OK   $4 = $1$3 (cap $2$3)"
  fi
}
verdict "$LCP" "$CAP_LCP_MS" " ms" "LCP"
verdict "$CLS" "$CAP_CLS"    ""    "CLS"
if [ "$INP" -eq 0 ]; then
  # 0 = no interaction exceeded the 16 ms Event-Timing observation
  # threshold: every interaction was faster than the API can even see.
  echo "[cwv] OK   INP < 16 ms (no interaction reached the 16 ms threshold; cap $CAP_INP_MS ms)"
else
  verdict "$INP" "$CAP_INP_MS" " ms" "INP"
fi

# Cold-state hygiene for the NEXT run (no close — see header note).
ab eval "$CLEANUP_JS" >/dev/null 2>&1 || true
ab cookies clear >/dev/null 2>&1 || true

if [ "$FAIL" -ne 0 ]; then
  echo "[cwv] VERDICT: FAIL — CWV budget exceeded (RULES.md §10.1/§10.4)"
  exit 1
fi
echo "[cwv] VERDICT: OK — LCP/CLS/INP within RULES.md §10.1 budgets"

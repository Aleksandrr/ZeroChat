# DAST Smoke Set (PayloadsAllTheThings)

Black-box payload sweep against the running backend — the CI-companion to
the unit/integration suites. Added per security-audit recommendation P3
(Task 16 report §7): keep the DAST scripts executable in-repo so every
release re-runs the same attack surface checks that found F-1…F-6.

## Layout

| File                | Purpose                                                              |
| ------------------- | -------------------------------------------------------------------- |
| `start-server.sh`   | Boots `dist/server.js` in production mode against `zerochat_dast` with fresh random secrets (never committed). |
| `dast-main.mjs`     | Main sweep — 61 checks: headers/CSP/CORS, SQLi, JWT attacks, IDOR, XSS storage, path traversal, CSRF/Origin, prototype pollution, enumeration, token rotation, info disclosure, body limits, WS abuse. |
| `dast-followup.mjs` | Signal/WS phase — 15 checks: prekey bundles, full WS handshake, group-info IDOR, one-time prekey atomicity, publish limits. |
| `dast-ratelimit.mjs`| Rate-limit phase — login 429 on the 11th, register on the 6th, global on the 101st (needs default limits — restart without the overrides). |
| `run-smoke.sh`      | Orchestrator: boot → sweep → teardown; exit 1 on any VULN finding.   |

## Usage

```bash
cd backend
npm run build                 # dist/server.js must exist
npm run dast:smoke            # boot + main sweep + teardown
node scripts/dast/dast-followup.mjs     # extra WS phase (server must be up)
```

## Conventions

- Results print to stdout AND to `results-main.json.log` (JSON lines of
  `{category, name, status, details}`).
- `PASS` — attack repelled; `INFO` — documented design decision (see
  `docs/project/security.md`, риск-реестр); `VULN` — regression, fails the run;
  `FAIL` — script-side anomaly to investigate manually.
- The DAST database (`zerochat_dast`) is throwaway: scripts create their
  own suffixed users and never touch live data.
- `LOGIN_RATE_LIMIT_MAX`/`AUTH_RATE_LIMIT_MAX`/`RATE_LIMIT_MAX` are raised
  for functional phases by `start-server.sh`; run the rate-limit phase
  against a server started with the default limits.

## Historical baseline

Task 16 (2026-09-09): 47 PASS / 4 VULN / 1 FAIL before fixes → all six
findings (F-1 IDOR sender-key, F-2 login timing oracle, F-3 200-for-
non-participants, F-4 sharp CVE, F-5 JWT alg pinning, F-6 health detail
exposure) fixed and re-verified. The full narrative lives in the Task 16
worklog entry; machine-readable protocols of that run are archived with
the release (download/zerochat-dast/).

#!/usr/bin/env bash
#
# ZeroChat — collect release archives
#
# Собирает релизные артефакты текущего состояния репозитория:
#   zerochat-<stamp>-<sha>.bundle          — полный git-bundle (вся история)
#   zerochat-<stamp>-<sha>-source.tar.gz   — исходники (git archive HEAD)
#   zerochat-<stamp>-<sha>-deploy.tar.gz   — deploy-архив: готовые dist +
#           runtime-Dockerfile'ы + compose (runtime-вариант) + deploy.sh
#   zerochat-github-<stamp>-<sha>.bundle/.tar.gz — «чистый» репозиторий
#           одним коммитом для полной замены на GitHub
#
# Архивы складываются в ~/zerochat-archives/ (вне воркспейса — переживает
# откаты окружения) и my-project/upload/zerochat-archives/ (внутри
# воркспейса). Протокол v2 (ADR-0002): архивы НИКОГДА не коммитятся в git —
# бандл, положенный в репозиторий, который он сам снимает, раздувает историю
# рекурсивно (.git дорос до 3.7 ГБ к итерации #20); и НЕ кладутся в
# download/ — там по директиве владельца (2026-09-19) только плоская
# витрина из трёх новейших релизных архивов. Retention: хранятся
# последние ZEROCHAT_ARCHIVE_KEEP (по умолчанию 2) итераций + защищённые
# артефакты (recovered-parallel-work*, pre-prune*); старые удаляются.
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"          # repository root
WORKSPACE_ROOT="$REPO_ROOT"                             # repo lives at the workspace root
STAMP="$(date +%Y%m%d-%H%M)"
SHA="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo nogit)"
if ! git -C "$REPO_ROOT" rev-parse HEAD >/dev/null 2>&1; then
  echo "[archives] WARN: $REPO_ROOT не является git-репозиторием сам по себе" >&2
fi
WS_SHA="$(git -C "$WORKSPACE_ROOT" rev-parse --short HEAD 2>/dev/null || echo nogit)"

OUT_DIRS=("$HOME/zerochat-archives" "$WORKSPACE_ROOT/upload/zerochat-archives")
for d in "${OUT_DIRS[@]}"; do mkdir -p "$d"; done

log() { printf '\033[1;34m[archives]\033[0m %s\n' "$*"; }

log "STAMP=$STAMP  workspace HEAD=$WS_SHA"

# ---- 1. Сборка артефактов (dist для deploy-архива) --------------------------
log "Компиляция backend (tsc -> dist, plain Node ESM)..."
( cd "$REPO_ROOT/backend" && npx prisma generate >/dev/null 2>&1 && npm run build >/dev/null )

log "Сборка frontend (vite build, same-origin /api и /ws)..."
# Same-origin API/WS: nginx (frontend container) proxies /api и /ws на
# backend — бандл деплой-архива должен адресоваться от того же origin,
# откуда открыта страница (localhost/LAN-IP/домен — см. lib/config/urls.ts).
( cd "$REPO_ROOT/frontend" && \
    VITE_API_URL=/api VITE_WS_URL=/ws npm run build >/dev/null )

# ---- 2. git bundle (полная история воркспейса) -------------------------------
BUNDLE="zerochat-${STAMP}-${WS_SHA}.bundle"
log "git bundle (вся история): $BUNDLE"
git -C "$WORKSPACE_ROOT" bundle create "/tmp/${BUNDLE}" --all >/dev/null 2>&1

# ---- 3. source tar.gz (только отслеживаемые файлы репозитория) ---------------
SOURCE_TGZ="zerochat-${STAMP}-${WS_SHA}-source.tar.gz"
log "source-архив: $SOURCE_TGZ"
git -C "$WORKSPACE_ROOT" archive --format=tar.gz \
  --prefix="zerochat/" HEAD > "/tmp/${SOURCE_TGZ}"

# ---- 4. deploy tar.gz ---------------------------------------------------------
DEPLOY_TGZ="zerochat-${STAMP}-${WS_SHA}-deploy.tar.gz"
log "deploy-архив: $DEPLOY_TGZ"

STAGE="$(mktemp -d /tmp/zerochat-deploy-stage.XXXXXX)"
D="$STAGE/zerochat-deploy"
mkdir -p "$D/backend" "$D/frontend"

# backend: готовый dist + prisma + манифесты
cp -r "$REPO_ROOT/backend/dist"            "$D/backend/dist"
cp -r "$REPO_ROOT/backend/prisma"          "$D/backend/prisma"
cp    "$REPO_ROOT/backend/prisma.config.ts" "$D/backend/prisma.config.ts"
cp    "$REPO_ROOT/backend/package.json"     "$D/backend/package.json"
cp    "$REPO_ROOT/backend/package-lock.json" "$D/backend/package-lock.json"
cp    "$REPO_ROOT/backend/.env.example"     "$D/backend/.env.example"

# frontend: собранный SPA + nginx-компоненты
cp -r "$REPO_ROOT/frontend/dist"             "$D/frontend/dist"
cp    "$REPO_ROOT/frontend/nginx.conf.template" "$D/frontend/nginx.conf.template"
cp    "$REPO_ROOT/frontend/docker-entrypoint.sh" "$D/frontend/docker-entrypoint.sh"

# runtime-Dockerfile'ы (+ их per-dockerignore)
cp "$REPO_ROOT/Dockerfile.backend.runtime"  "$D/"
cp "$REPO_ROOT/Dockerfile.backend.runtime.dockerignore" "$D/"
cp "$REPO_ROOT/Dockerfile.frontend.runtime" "$D/"
cp "$REPO_ROOT/Dockerfile.frontend.runtime.dockerignore" "$D/"
cp "$REPO_ROOT/.dockerignore"               "$D/.dockerignore"
cp "$REPO_ROOT/.env.docker.example"         "$D/"
cp "$REPO_ROOT/deploy.sh"                   "$D/deploy.sh"
chmod +x "$D/deploy.sh" "$D/frontend/docker-entrypoint.sh"

# docker-compose.yml: RUNTIME-вариант (указывает на runtime-Dockerfile'ы,
# без build-args). Генерируется из репозиторного source-варианта.
python3 - "$REPO_ROOT/docker-compose.yml" "$D/docker-compose.yml" <<'PYEOF'
import sys

src_path, dst_path = sys.argv[1], sys.argv[2]
with open(src_path) as f:
    lines = f.readlines()

out = []
skip_args_block = False
for line in lines:
    s = line.strip()
    # Skip the frontend build-args block (runtime image takes no args)
    if s == 'args:':
        skip_args_block = True
        continue
    if skip_args_block:
        if s and not s.startswith('#') and not s.startswith('VITE_BASE_PATH'):
            skip_args_block = False
            # fall through and process this line normally
        elif s.startswith('#') or s.startswith('VITE_BASE_PATH'):
            continue
        else:
            continue
    replaced = line.replace('dockerfile: Dockerfile.backend',
                            'dockerfile: Dockerfile.backend.runtime')
    replaced = replaced.replace('dockerfile: Dockerfile.frontend',
                                'dockerfile: Dockerfile.frontend.runtime')
    out.append(replaced)

header = """\
# ============================================================================
# ZeroChat — full application stack from PREBUILT artifacts (deploy archive)
#
# Identical to docker-compose.yml, but the images are built from the
# compiled dist/ payloads shipped in the deploy archive instead of the
# TypeScript sources. The deploy archive ships this file AS
# "docker-compose.yml" (see scripts/collect-release-archives.sh), so the
# usual `docker compose up -d --build` / `./deploy.sh` work unchanged.
# ============================================================================

"""
with open(dst_path, 'w') as f:
    f.write(header + ''.join(out))
PYEOF

# README.txt для архива
cat > "$D/README.txt" <<EOF
ZeroChat release archive — ${WS_SHA} (${STAMP})
================================================

QUICK START (docker, recommended):
  ./deploy.sh                  # generates secrets + invite code, builds,
                               # starts, auto-configures CORS origins, checks
  — или вручную —
  cp .env.docker.example .env  # задать секреты (openssl rand -hex 32)
  docker compose up -d --build
  → http://localhost:8080      (порт — FRONTEND_PORT в .env; проверка занятости:
                                 ss -ltn | grep 8080)

  Стек: postgres:16 (volume pgdata, healthcheck) + backend (миграции при
  старте, plain node) + frontend (nginx, проксирует /api и /ws, BASE_PATH
  для sub-path через FRONTEND_BASE_PATH в .env).

  РЕГИСТРАЦИЯ: по умолчанию ТОЛЬКО ПО ИНВАЙТАМ. Инвайт-код печатается в
  выводе deploy.sh; управление: ./deploy.sh --invites | --rotate-invite,
  REGISTRATION_MODE=open в .env для свободной регистрации.

  CORS/CSRF origins (FRONTEND_URL) настраиваются deploy.sh'ом автоматически
  (localhost + 127.0.0.1 + все LAN-IP); текущий allowlist виден в
  /api/health (поле cors.origins). Свои домены: ./deploy.sh --set-origin URL.

Contents:
  backend/    — compiled dist/ (Node ESM), prisma migrations + schema,
                package manifests, .env.example
  frontend/   — built static bundle (dist/) + nginx template/entrypoint
  Dockerfile.backend.runtime / Dockerfile.frontend.runtime — образы из
                ГОТОВЫХ артефактов (исходники не нужны)
  docker-compose.yml — стек целиком (runtime-вариант)
  deploy.sh   — генерация секретов + инвайтов + сборка + старт + авто-origin
                + проверки + очистка

Backend deploy (manual, без docker):
  1. npm ci --omit=dev (backend/)
  2. npx prisma migrate deploy   (DATABASE_URL из .env, см. .env.example)
  3. node dist/server.js         (все 5 секретов обязательны в проде,
                                  см. .env.example / secrets-check)

Frontend deploy (manual):
  serve frontend/dist/ как статический корень; бандл собран с same-origin
  /api и /ws — проксируйте эти префиксы на backend:3001 (nginx template
  приложен). Для https://host/zerochat/ пересоберите фронт из исходников с
  VITE_BASE_PATH=/zerochat/ (см. README-DEPLOY.md в репозитории).

NOTE (sub-path): runtime BASE_PATH покрывает маршрутизацию nginx, но asset
URLs запекаются при сборке — для подкаталога нужна пересборка фронтенда.
EOF

tar -czf "/tmp/${DEPLOY_TGZ}" -C "$STAGE" zerochat-deploy
rm -rf "$STAGE"

# ---- 5. GitHub-пакет: «чистый» репозиторий одним коммитом ---------------------
log "GitHub-пакет (один коммит, вся кодовая база)..."
GH_STAGE="$(mktemp -d /tmp/zerochat-github-stage.XXXXXX)"
GH="$GH_STAGE/zerochat"
mkdir -p "$GH"
git -C "$WORKSPACE_ROOT" archive --format=tar HEAD | tar -x -C "$GH"
git -C "$GH" init -q -b main
git -C "$GH" add -A
git -C "$GH" -c user.name="ZeroChat Release" -c user.email="release@zerochat.local" \
  commit -q -m "ZeroChat: E2EE messenger — security-hardened, docker-deployable

- Fastify + Prisma backend, React 19 + Vite frontend, Signal Protocol (PQ X3DH)
- Security audit applied: npm audit 0 vulnerabilities, SAST/DAST fixes
- Invite-based registration (default), timing-safe code compare
- Multi-origin CORS/CSRF allowlist (FRONTEND_URL) — deploy.sh auto-configures
- plain-Node ESM dist, docker compose stack + runtime images + deploy.sh
- Sub-path deployment support (VITE_BASE_PATH / FRONTEND_BASE_PATH)"
GH_SHA="$(git -C "$GH" rev-parse --short HEAD)"
GH_BUNDLE="zerochat-github-${STAMP}-${GH_SHA}.bundle"
GH_TGZ="zerochat-github-${STAMP}-${GH_SHA}.tar.gz"
git -C "$GH" bundle create "$GH_STAGE/${GH_BUNDLE}" --all >/dev/null 2>&1
git -C "$GH" bundle verify "$GH_STAGE/${GH_BUNDLE}" >/dev/null 2>&1
tar -czf "$GH_STAGE/${GH_TGZ}" -C "$GH_STAGE" zerochat
mv "$GH_STAGE/${GH_BUNDLE}" "$GH_STAGE/${GH_TGZ}" /tmp/ 2>/dev/null || true
rm -rf "$GH_STAGE"

# ---- 6. Разложить по двум директориям ----------------------------------------
log "Копирование в: ${OUT_DIRS[*]}"
for d in "${OUT_DIRS[@]}"; do
  cp "/tmp/${BUNDLE}" "$d/"
  cp "/tmp/${SOURCE_TGZ}" "$d/"
  cp "/tmp/${DEPLOY_TGZ}" "$d/"
  cp "/tmp/${GH_BUNDLE}" "$d/" 2>/dev/null || true
  cp "/tmp/${GH_TGZ}"   "$d/" 2>/dev/null || true
done
rm -f "/tmp/${BUNDLE}" "/tmp/${SOURCE_TGZ}" "/tmp/${DEPLOY_TGZ}" "/tmp/${GH_BUNDLE}" "/tmp/${GH_TGZ}"

# ---- 7. Retention: последние N итераций (ADR-0002) ---------------------------
# Защищены от удаления: recovered-parallel-work*, pre-prune* (чекпоинты).
KEEP="${ZEROCHAT_ARCHIVE_KEEP:-2}"
for d in "${OUT_DIRS[@]}"; do
  stamps="$(cd "$d" && ls zerochat-*.bundle zerochat-*.tar.gz 2>/dev/null \
    | grep -vE 'pre-prune|recovered-parallel-work' \
    | sed -E 's/^zerochat-(github-)?([0-9]{8}-[0-9]{4})-.*/\2/' | sort -u || true)"
  total="$(printf '%s\n' "$stamps" | grep -c . || true)"
  if [ "$total" -gt "$KEEP" ]; then
    while IFS= read -r st; do
      [ -z "$st" ] && continue
      rm -f "$d"/zerochat-"$st"-* "$d"/zerochat-github-"$st"-*
      log "retention: старая итерация $st удалена из $d"
    done <<< "$(printf '%s\n' "$stamps" | head -n $((total - KEEP)))"
  fi
done

# ---- 8. SHA256SUMS (RULES.md §11.4): суммы рядом с архивами -------------------
# Файл перезаписывается на каждый сбор; в сами архивы не кладётся.
for d in "${OUT_DIRS[@]}"; do
  ( cd "$d" && sha256sum zerochat-*.bundle zerochat-*.tar.gz 2>/dev/null > SHA256SUMS.txt )
done
log "SHA256SUMS.txt обновлён в обеих директориях"

log "Готово. Артефакты:"
for d in "${OUT_DIRS[@]}"; do
  echo "  $d:"
  ls -la "$d" | grep "$STAMP" || true
done

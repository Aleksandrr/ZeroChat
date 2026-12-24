#!/usr/bin/env bash
#
# ZeroChat — ci-release.sh — CI-сборка артефактов GitHub Release (RULES.md §7.6, §11).
#
# В отличие от scripts/make-release.sh (релизная машина владельца: три архива,
# versions-стор и витрины download//upload/), этот скрипт собирает ТОЛЬКО
# артефакты GitHub Release в dist-release/:
#
#   github-<version>.zip  — исходники релиза (§11.3), тот же состав, что локально;
#   deploy-<version>.zip  — runtime-стек (§11.2); состав СИНХРОННЫЙ ПОРТ
#                           make-release.sh §3 — изменения вносить в оба места;
#   sbom-backend.cdx.json / sbom-frontend.cdx.json — SBOM (§7.6), `npm sbom`
#                           --sbom-format cyclonedx --sbom-type application
#                           (npm 11 отдаёт CycloneDX 1.5; локальный стор — 1.6
#                           от той же npm — расхождение спецификации допустимо,
#                           §7.6 формат пинит как CycloneDX, не версию схемы);
#   SHA256SUMS.txt        — суммы всех четырёх артефактов;
#   RELEASE-NOTES.md      — раздел текущей версии из CHANGELOG.md + состав.
#
# Гейт: на теговом прогоне (GITHUB_REF_TYPE=tag) ref обязан совпадать с тегом
# VERSION; локально/на dispatch проверка пропускается.
# Требования: Node 24 / npm 11, чистый checkout тега. Вызывается
# .github/workflows/release.yml; вручную: bash scripts/ci-release.sh из корня.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="$(cat "$REPO_ROOT/VERSION")"
TAG="v${VERSION//+/-}"                                  # '+' в git-ref запрещён

log() { printf '[ci-release] %s\n' "$*"; }
die() { printf '[ci-release] FATAL: %s\n' "$*" >&2; exit 1; }

if [ "${GITHUB_REF_TYPE:-}" = "tag" ] && [ "${GITHUB_REF_NAME:-}" != "$TAG" ]; then
  die "ref ${GITHUB_REF_NAME} не совпадает с тегом $TAG (VERSION=$VERSION)"
fi
log "VERSION=$VERSION  TAG=$TAG"

OUT="$REPO_ROOT/dist-release"
rm -rf "$OUT"
mkdir -p "$OUT"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# ---- 1. Сборка обеих сторон -----------------------------------------------------
log "backend: npm ci + prisma generate + build"
( cd backend \
  && npm ci --no-audit --no-fund \
  && npx prisma generate \
  && npm run build )

log "frontend: npm ci + prepare:assets + build"
( cd frontend \
  && npm ci --legacy-peer-deps --no-audit --no-fund \
  && npm run prepare:assets \
  && VITE_API_URL=/api VITE_WS_URL=/ws npm run build )

# ---- 2. SBOM (§7.6): npm sbom, CycloneDX ----------------------------------------
log "SBOM (npm sbom, CycloneDX)"
( cd backend  && npm sbom --sbom-format cyclonedx --sbom-type application > "$OUT/sbom-backend.cdx.json" )
( cd frontend && npm sbom --sbom-format cyclonedx --sbom-type application > "$OUT/sbom-frontend.cdx.json" )

# ---- 3. github-<version>.zip (§11.3) — git archive HEAD --------------------------
GH="$STAGE/zerochat"
mkdir -p "$GH"
git -C "$REPO_ROOT" archive --format=tar HEAD | tar -x -C "$GH"
GH_ZIP="github-${VERSION}.zip"
python3 - "$STAGE/zerochat" "$OUT/$GH_ZIP" <<'PYEOF'
import sys, zipfile
from pathlib import Path

src, out = Path(sys.argv[1]), sys.argv[2]
base = src.parent
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for p in sorted(src.rglob("*")):
        if p.is_file():
            z.write(p, p.relative_to(base))
print(f"github zip: {len(zipfile.ZipFile(out).namelist())} files -> {out}")
PYEOF

# ---- 4. deploy-<version>.zip (§11.2) — синхронный порт make-release.sh §3 --------
D="$STAGE/deploy-root"
mkdir -p "$D/backend" "$D/frontend" "$D/deploy" "$D/sbom"

# backend: готовый dist + prisma + манифесты
cp -r "$REPO_ROOT/backend/dist"              "$D/backend/dist"
cp -r "$REPO_ROOT/backend/prisma"            "$D/backend/prisma"
cp    "$REPO_ROOT/backend/prisma.config.ts"   "$D/backend/prisma.config.ts"
cp    "$REPO_ROOT/backend/package.json"       "$D/backend/package.json"
cp    "$REPO_ROOT/backend/package-lock.json"  "$D/backend/package-lock.json"
cp    "$REPO_ROOT/backend/.env.example"       "$D/backend/.env.example"
cp    "$REPO_ROOT/backend/.npmrc"             "$D/backend/.npmrc"

# frontend: собранный SPA + nginx-компоненты
cp -r "$REPO_ROOT/frontend/dist"                   "$D/frontend/dist"
cp    "$REPO_ROOT/frontend/nginx.conf.template"    "$D/frontend/nginx.conf.template"
cp    "$REPO_ROOT/frontend/docker-entrypoint.sh"   "$D/frontend/docker-entrypoint.sh"

# runtime-Dockerfile'ы + compose (runtime-вариант) + deploy.sh + доки + SBOM
cp "$REPO_ROOT/Dockerfile.backend.runtime"               "$D/"
cp "$REPO_ROOT/Dockerfile.backend.runtime.dockerignore"  "$D/"
cp "$REPO_ROOT/Dockerfile.frontend.runtime"              "$D/"
cp "$REPO_ROOT/Dockerfile.frontend.runtime.dockerignore" "$D/"
cp "$REPO_ROOT/.dockerignore"                            "$D/.dockerignore"
cp "$REPO_ROOT/.env.docker.example"                      "$D/.env.docker.example"
cp "$REPO_ROOT/deploy/livekit.yaml"                      "$D/deploy/livekit.yaml"
cp "$REPO_ROOT/deploy.sh"                                "$D/deploy.sh"
cp "$REPO_ROOT/README-DEPLOY.md"                         "$D/README-DEPLOY.md"
cp "$REPO_ROOT/VERSION"                                  "$D/VERSION"
cp "$REPO_ROOT/CHANGELOG.md"                             "$D/CHANGELOG.md"
cp "$REPO_ROOT/LICENSE"                                  "$D/LICENSE"
cp "$OUT/sbom-backend.cdx.json"                          "$D/sbom/backend.cdx.json"
cp "$OUT/sbom-frontend.cdx.json"                         "$D/sbom/frontend.cdx.json"
chmod +x "$D/deploy.sh" "$D/frontend/docker-entrypoint.sh"

# docker-compose.yml: RUNTIME-вариант (трансформер — синхронная копия
# make-release.sh §3; единственная реализация преобразования — там)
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
# "docker-compose.yml" (see scripts/make-release.sh), so the usual
# `docker compose up -d --build` / `./deploy.sh` work unchanged.
# ============================================================================

"""
with open(dst_path, 'w') as f:
    f.write(header + ''.join(out))
PYEOF

DEPLOY_ZIP="deploy-${VERSION}.zip"
python3 - "$STAGE/deploy-root" "$OUT/$DEPLOY_ZIP" <<'PYEOF'
import sys, zipfile
from pathlib import Path

src, out = Path(sys.argv[1]), sys.argv[2]
base = src.parent
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for p in sorted(src.rglob("*")):
        if p.is_file():
            z.write(p, p.relative_to(base))
print(f"deploy zip: {len(zipfile.ZipFile(out).namelist())} files -> {out}")
PYEOF

# ---- 5. Суммы и заметки ----------------------------------------------------------
( cd "$OUT" \
  && sha256sum "$GH_ZIP" "$DEPLOY_ZIP" sbom-backend.cdx.json sbom-frontend.cdx.json \
     > SHA256SUMS.txt )

VER_HEADING="${VERSION/+build./ build }"   # 1.3.0+build.27 -> "1.3.0 build 27"
{
  echo "# ZeroChat ${VERSION}"
  echo
  awk -v h="## ${VER_HEADING}" 'index($0,h)==1{p=1;next} /^## /{p=0} p' "$REPO_ROOT/CHANGELOG.md"
  echo
  echo "## Артефакты релиза"
  echo
  echo "- \`github-${VERSION}.zip\` — исходники релиза (§11.3): после распаковки — рабочий репозиторий."
  echo "- \`deploy-${VERSION}.zip\` — runtime-стек (§11.2): собранные dist, runtime-Dockerfile'ы, compose, SBOM."
  echo "- \`sbom-backend.cdx.json\` / \`sbom-frontend.cdx.json\` — SBOM обеих сторон (CycloneDX, npm sbom), §7.6."
  echo "- \`SHA256SUMS.txt\` — суммы артефактов релиза."
} > "$OUT/RELEASE-NOTES.md"

log "готово:"
( cd "$OUT" && ls -la | grep -vE '^total|^\.$|^\.\.$' | sed 's/^/  /' )
log "SHA256:"
sed 's/^/  /' "$OUT/SHA256SUMS.txt"

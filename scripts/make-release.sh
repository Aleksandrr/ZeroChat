#!/usr/bin/env bash
#
# ZeroChat — make-release.sh — сборка РЕЛИЗНЫХ архивов формата RULES.md §11.
#
# Директива владельца 2026-09-19: на выходе РОВНО ТРИ АРХИВА —
# «три последние версии приложения, гитхаб и релиз (деплой)»:
#
#   versions-<version>.tar.gz — ТРИ ПОСЛЕДНИЕ версии приложения, каждая —
#        полным §11-набором (github+deploy zips, SBOM, SHA256SUMS);
#   github-<version>.zip (§11.3) — исходники текущего релиза + README.md +
#        LICENSE + .gitignore + .github/workflows + docs/; без node_modules,
#        билд-артефактов, секретов и локальных конфигов. После распаковки:
#        cd zerochat && git init && git add . && git push — репозиторий рабочий.
#   deploy-<version>.zip (§11.2) — runtime-стек текущего релиза: собранные
#        dist-артефакты, runtime-Dockerfile'ы, docker-compose.yml (runtime-
#        вариант), .env.docker.example, deploy.sh, README-DEPLOY.md + SBOM (§7.6).
#   SHA256SUMS.txt (§11.4) — суммы всех трёх архивов; лежит рядом с ними,
#        в сами архивы не кладётся.
#
# Предусловия (§11.5, проверяются вызывающим ДО запуска):
#   - ворота 2.2 зелёные (lint/tsc/vitest/build обеих сторон, audit 0/0);
#   - VERSION и CHANGELOG обновлены; SBOM лежит в .release-store/sbom/;
#   - рабочее дерево чистое и HEAD == тег v<version>.
# Скрипт это верифицирует и отказывается работать при нарушениях.
#
# Локации (единственная схема, без дублирующих хранилищ):
#   ~/zerochat-release/<version>/   — хранилище полных наборов (retention 3
#                                     последние версии; из него собирается
#                                     versions-<v>.tar.gz)
#   <workspace>/download/           — витрина: РОВНО три архива + SHA256SUMS.txt
#   <workspace>/upload/             — те же три архива + SHA256SUMS.txt
#                                     (плоско, верхний уровень файловой панели
#                                     задачи; чужие файлы не трогаются)
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"          # repository root
WORKSPACE_ROOT="$REPO_ROOT"                             # repo lives at the workspace root

VERSION="$(cat "$REPO_ROOT/VERSION")"
TAG="v${VERSION//+/-}"                                  # '+' в git-ref запрещён

log() { printf '\033[1;34m[release]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[release] FATAL:\033[0m %s\n' "$*" >&2; exit 1; }

# ---- 0. Верификация релизного гейта (§11.5) -----------------------------------
log "VERSION=$VERSION  TAG=$TAG"

[ -n "$VERSION" ] || die "пустой VERSION"
cd "$WORKSPACE_ROOT"

# Рабочее дерево чистое (никаких незакоммиченных правок в релизном дереве)
if [ -n "$(git -C "$WORKSPACE_ROOT" status --porcelain)" ]; then
  die "рабочее дерево не чистое — закоммитьте правки перед релизом"
fi

# HEAD указывает на релизный тег
HEAD_SHA="$(git -C "$WORKSPACE_ROOT" rev-parse "HEAD^{commit}" 2>/dev/null || true)"
TAG_SHA="$(git -C "$WORKSPACE_ROOT" rev-parse "${TAG}^{commit}" 2>/dev/null || true)"
[ -n "$TAG_SHA" ] || die "тег $TAG не найден — создайте: git tag $TAG"
[ "$HEAD_SHA" = "$TAG_SHA" ] || die "HEAD не совпадает с тегом $TAG"

# Обязательные файлы §11.2/§11.3/§7.6 присутствуют в релизном дереве
for f in LICENSE README.md README-DEPLOY.md .gitignore deploy.sh \
         .github/workflows/ci.yml; do
  git -C "$WORKSPACE_ROOT" cat-file -e "HEAD:$f" 2>/dev/null \
    || die "в релизном дереве отсутствует $f (RULES.md §11)"
done
# SBOM (§7.6) — релизный артефакт, в дереве НЕ коммитится (iter74):
# генерируется в .release-store/sbom/ (gitignored), уходит в deploy-zip,
# versions-стор и релиз-артефакты GitHub.
for f in "$REPO_ROOT/.release-store/sbom/backend.cdx.json" \
         "$REPO_ROOT/.release-store/sbom/frontend.cdx.json"; do
  [ -s "$f" ] || die "SBOM не найден или пуст: $f (сгенерируйте в .release-store/sbom/)"
done

# Ни одного трекаемого секрета/локального конфига (§7.4, §11.3)
BAD_ENVS="$(git -C "$WORKSPACE_ROOT" ls-tree -r --name-only HEAD \
  | grep -E '(^|/)\.env$' || true)"
[ -z "$BAD_ENVS" ] || die "трекаются .env-файлы (секреты!): $BAD_ENVS"

log "релизный гейт: дерево чистое, тег совпадает, состав §11 в порядке"

# ---- 1. Свежие сборки для deploy-архива ---------------------------------------
log "сборка backend dist (tsc -> plain Node ESM)..."
( cd "$REPO_ROOT/backend" && npx prisma generate >/dev/null 2>&1 && npm run build >/dev/null )

log "сборка frontend dist (vite, same-origin /api и /ws)..."
( cd "$REPO_ROOT/frontend" && VITE_API_URL=/api VITE_WS_URL=/ws npm run build >/dev/null 2>&1 )

# ---- 2. github-<version>.zip (§11.3) -------------------------------------------
STAGE="$(mktemp -d /tmp/zerochat-release.XXXXXX)"
trap 'rm -rf "$STAGE"' EXIT

GH="$STAGE/zerochat"
mkdir -p "$GH"
git -C "$WORKSPACE_ROOT" archive --format=tar HEAD | tar -x -C "$GH"

# Контроль состава: запретные артефакты не должны попасть (git archive по
# трекаемым файлам уже их исключает — страховочная проверка)
for bad in node_modules dist .env; do
  if find "$GH" -name "$bad" -maxdepth 3 | grep -q .; then
    die "в github-архив просочился $bad"
  fi
done

GH_ZIP="github-${VERSION}.zip"
python3 - "$STAGE" "$GH_ZIP" zerochat <<'PYEOF'
import sys, zipfile
stage, name, root = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(f"{stage}/{name}", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for p in sorted(__import__("pathlib").Path(f"{stage}/{root}").rglob("*")):
        if p.is_file():
            z.write(p, p.relative_to(stage))
print(f"github zip: {sum(1 for _ in zipfile.ZipFile(f'{stage}/{name}').namelist())} files")
PYEOF

# ---- 3. deploy-<version>.zip (§11.2) ------------------------------------------
D="$STAGE/deploy-root"
mkdir -p "$D/backend" "$D/frontend"

# backend: готовый dist + prisma + манифесты
cp -r "$REPO_ROOT/backend/dist"              "$D/backend/dist"
cp -r "$REPO_ROOT/backend/prisma"            "$D/backend/prisma"
cp    "$REPO_ROOT/backend/prisma.config.ts"   "$D/backend/prisma.config.ts"
cp    "$REPO_ROOT/backend/package.json"       "$D/backend/package.json"
cp    "$REPO_ROOT/backend/package-lock.json"  "$D/backend/package-lock.json"
cp    "$REPO_ROOT/backend/.env.example"       "$D/backend/.env.example"
cp    "$REPO_ROOT/backend/.npmrc"             "$D/backend/.npmrc"

# frontend: собранный SPA + nginx-компоненты
cp -r "$REPO_ROOT/frontend/dist"              "$D/frontend/dist"
cp    "$REPO_ROOT/frontend/nginx.conf.template"    "$D/frontend/nginx.conf.template"
cp    "$REPO_ROOT/frontend/docker-entrypoint.sh"   "$D/frontend/docker-entrypoint.sh"

# runtime-Dockerfile'ы + compose (runtime-вариант) + deploy.sh + доки + SBOM
cp "$REPO_ROOT/Dockerfile.backend.runtime"             "$D/"
cp "$REPO_ROOT/Dockerfile.backend.runtime.dockerignore" "$D/"
cp "$REPO_ROOT/Dockerfile.frontend.runtime"             "$D/"
cp "$REPO_ROOT/Dockerfile.frontend.runtime.dockerignore" "$D/"
cp "$REPO_ROOT/.dockerignore"                           "$D/.dockerignore"
cp "$REPO_ROOT/.env.docker.example"                     "$D/.env.docker.example"
# LiveKit SFU config: docker-compose mounts ./deploy/livekit.yaml into the
# livekit container (calls profile) — without this copy the mount breaks.
mkdir -p "$D/deploy"
cp "$REPO_ROOT/deploy/livekit.yaml"                     "$D/deploy/livekit.yaml"
cp "$REPO_ROOT/deploy.sh"                               "$D/deploy.sh"
cp "$REPO_ROOT/README-DEPLOY.md"                        "$D/README-DEPLOY.md"
cp "$REPO_ROOT/VERSION"                                 "$D/VERSION"
cp "$REPO_ROOT/CHANGELOG.md"                            "$D/CHANGELOG.md"
cp "$REPO_ROOT/LICENSE"                                 "$D/LICENSE"
mkdir -p "$D/sbom"
cp "$REPO_ROOT/.release-store/sbom/backend.cdx.json"              "$D/sbom/"
cp "$REPO_ROOT/.release-store/sbom/frontend.cdx.json"             "$D/sbom/"
chmod +x "$D/deploy.sh" "$D/frontend/docker-entrypoint.sh"

# docker-compose.yml: RUNTIME-вариант (трансформер определён здесь —
# единственная реализация преобразования)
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
python3 - "$STAGE" "$DEPLOY_ZIP" deploy-root <<'PYEOF'
import sys, zipfile
stage, name, root = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(f"{stage}/{name}", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for p in sorted(__import__("pathlib").Path(f"{stage}/{root}").rglob("*")):
        if p.is_file():
            z.write(p, p.relative_to(stage))
print(f"deploy zip: {sum(1 for _ in zipfile.ZipFile(f'{stage}/{name}').namelist())} files")
PYEOF

# ---- 4. Набор версии в хранилище -----------------------------------------------
# Полный §11-набор текущей версии — ЕДИНСТВЕННОЕ хранилище ~/zerochat-release/
# (ретеншн 3 последние версии; из него собирается versions-<v>.tar.gz).
STORAGE="$HOME/zerochat-release"
VER_DIR="$STORAGE/$VERSION"
mkdir -p "$VER_DIR"
cp "$STAGE/$GH_ZIP" "$STAGE/$DEPLOY_ZIP" "$VER_DIR/"
cp "$REPO_ROOT/.release-store/sbom/backend.cdx.json" \
   "$REPO_ROOT/.release-store/sbom/frontend.cdx.json" "$VER_DIR/"
( cd "$VER_DIR" \
  && sha256sum "$GH_ZIP" "$DEPLOY_ZIP" backend.cdx.json frontend.cdx.json \
     > SHA256SUMS.txt )

# ---- 5. Ретеншн хранилища: 3 последние версии -----------------------------------
# Сортировка по (major, minor, patch, build) числами — build.10 > build.9.
python3 - "$STORAGE" 3 <<'PYEOF'
import re, shutil, sys
from pathlib import Path

storage, keep_n = Path(sys.argv[1]), int(sys.argv[2])
VER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)\+build\.(\d+)$")

def ver_key(name: str):
    m = VER_RE.match(name)
    return tuple(int(x) for x in m.groups()) if m else None

versions = sorted(
    (kv for kv in ((ver_key(d.name), d) for d in storage.iterdir() if d.is_dir())
     if kv[0] is not None),
    key=lambda kv: kv[0], reverse=True,
)
for _, d in versions[keep_n:]:
    shutil.rmtree(d)
    print(f"[release] retention: удалена старая версия {d.name}")
print("[release] хранилище: " + ", ".join(d.name for _, d in versions[:keep_n]))
PYEOF

# ---- 6. versions-<version>.tar.gz — три последние версии приложения -------------
VERSIONS_TGZ="versions-${VERSION}.tar.gz"
python3 - "$STORAGE" "$STAGE/$VERSIONS_TGZ" 3 <<'PYEOF'
import re, sys, tarfile
from pathlib import Path

storage, out_tgz, keep_n = Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3])
VER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)\+build\.(\d+)$")

def ver_key(name: str):
    m = VER_RE.match(name)
    return tuple(int(x) for x in m.groups()) if m else None

versions = sorted(
    (kv for kv in ((ver_key(d.name), d) for d in storage.iterdir() if d.is_dir())
     if kv[0] is not None),
    key=lambda kv: kv[0], reverse=True,
)
keep = [d for _, d in versions[:keep_n]]
if len(keep) < keep_n:
    sys.exit(f"FATAL: в хранилище меньше {keep_n} версий")

# Внутри архива версии идут от старшей к младшей (хронология).
with tarfile.open(out_tgz, "w:gz", compresslevel=9) as tar:
    for d in reversed(keep):
        tar.add(d, arcname=d.name)
print("versions tar.gz: " + ", ".join(d.name for d in reversed(keep)))
PYEOF

# ---- 7. Витрины: РОВНО три архива + SHA256SUMS ----------------------------------
# download/ — каноничная витрина; upload/ — верхний уровень файловой панели
# задачи. Обе плоские, обе получают один и тот же список. Артефакты прошлых
# прогонов вычищаются — но только опознанные как наши (по маскам имён);
# чужие файлы (исходные загрузки владельца и пр.) не трогаются.
( cd "$STAGE" && sha256sum "$GH_ZIP" "$DEPLOY_ZIP" "$VERSIONS_TGZ" > SHA256SUMS.txt )

SHOWCASES=("$WORKSPACE_ROOT/download" "$WORKSPACE_ROOT/upload")
# Инцидент 2026-09-19: файловая панель владельца («All files in task 130»)
# читает СТАРОЕ хранилище воркспейса, которое платформа смонтировала в новом
# окружении как /tmp/my-project. Если оно смонтировано — пишем и туда,
# иначе владелец не видит свежих релизных архивов.
if [ -d /tmp/my-project/download ]; then
  SHOWCASES+=("/tmp/my-project/download")
fi
for d in "${SHOWCASES[@]}"; do
  mkdir -p "$d"
  rm -f "$d"/github-*.zip "$d"/deploy-*.zip "$d"/versions-*.tar.gz \
        "$d"/zerochat-*-deploy.tar.gz "$d"/zerochat-*-source.tar.gz \
        "$d"/zerochat-github-*.tar.gz "$d"/zerochat-*.bundle \
        "$d"/SHA256SUMS.txt
  rm -rf "$d/zerochat-archives" "$d/zerochat-release"
  cp "$STAGE/$GH_ZIP" "$STAGE/$DEPLOY_ZIP" "$STAGE/$VERSIONS_TGZ" \
     "$STAGE/SHA256SUMS.txt" "$d/"
done

log "Готово. Релиз $VERSION — РОВНО три архива в двух витринах:"
for d in "${SHOWCASES[@]}"; do
  echo "  $d:"
  ( cd "$d" && ls -la | grep -vE '^total|^\.$|^\.\.$' | sed 's/^/    /' )
done
echo "  хранилище (retention 3): $STORAGE — $(ls "$STORAGE" | tr '\n' ' ')"
echo
log "SHA256:"
sed 's/^/    /' "$STAGE/SHA256SUMS.txt"

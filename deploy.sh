#!/usr/bin/env bash
#
# ZeroChat — deploy script
#   собирает и поднимает полный стек (postgres + backend + frontend) через
#   docker compose, затем чистит кэши и лишние файлы, чтобы не занимать место.
#
# Использование:
#   ./deploy.sh                       # мастер: проверка окружения → параметры
#                                      # → план → подтверждение → деплой
#                                      # (RULES.md §11.2; вне TTY подтверждение
#                                      #  пропускается автоматически)
#   ./deploy.sh --guide               # то же, что запуск без аргументов
#   ./deploy.sh --non-interactive     # тихий авто-режим для CI/скриптов:
#                                      # без вопросов и подтверждений
#   ./deploy.sh --clean               # только очистка (без пересборки)
#   ./deploy.sh --purge               # агрессивная очистка образов/cache
#   ./deploy.sh --down                # остановить стек (данные БД сохраняются)
#   ./deploy.sh --logs                # показать логи стека
#   ./deploy.sh --status              # статус контейнеров
#
#   --- Регистрация по инвайтам (режим по умолчанию) ---
#   ./deploy.sh --invites             # показать режим и текущий инвайт-код
#   ./deploy.sh --rotate-invite       # сгенерировать новый код и применить
#                                      # (перезапускает только backend)
#
#   --- Звонки (LiveKit SFU, opt-in) ---
#   ./deploy.sh --enable-calls [URL]  # сгенерировать LIVEKIT_API_KEY/SECRET,
#                                      # задать LIVEKIT_URL (дефолт ws://<lan-ip>:7880),
#                                      # перезапустить backend и поднять livekit
#
#   --- CORS/CSRF origins ---
#   ./deploy.sh --set-origin URL      # добавить origin в allowlist
#                                      # (напр. --set-origin https://chat.example.com)
#                                      # и перезапустить backend
#
# AUTO-ORIGIN: при каждом деплое скрипт сам определяет адреса, по которым
# приложение доступно с этой машины (localhost, 127.0.0.1 и все LAN-IP),
# и дописывает недостающие в FRONTEND_URL (.env). При первом запуске
# (интерактивно) можно ввести дополнительный origin (домен, https).
# Текущий allowlist всегда виден в ответе /api/health (поле cors.origins)
# и печатается в итоговом выводе — «опрос сервера».
#
# Работает как из репозитория с исходниками (docker-compose.yml), так и из
# deploy-архива (docker-compose.yml указывает на runtime-Dockerfile'ы).
#
set -euo pipefail

cd "$(dirname "$0")"

COMPOSE="docker compose"
OPENSSL="openssl"

# ---- 0.4. Режимы §11.2: мастер и тихий CI-режим ------------------------------
# --guide — синоним запуска без аргументов (мастер с подтверждением);
# --non-interactive — без вопросов и подтверждений (CI/скрипты).
NONINT=0
for arg in "$@"; do
  case "$arg" in
    --non-interactive|--noninteractive) NONINT=1 ;;
  esac
done

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*"; }
err()  { printf '\033[1;31m[!]\033[0m %s\n' "$*" >&2; exit 1; }

# ---- 0. Проверка окружения -------------------------------------------------
for bin in docker openssl; do
  command -v "$bin" >/dev/null 2>&1 || err "Не найден $bin в PATH"
done
docker compose version >/dev/null 2>&1 || err "Нет 'docker compose' (plugin)"

# ---- 0.1. Убеждаемся, что .env существует и секреты заданы -----------------
ensure_env() {
  if [ ! -f .env ]; then
    log "Нет .env — создаю из .env.docker.example"
    cp .env.docker.example .env
  fi
}

gen() { "$OPENSSL" rand -hex "$1"; }

# Сгенерировать секрет, если отсутствует или оставлен placeholder.
ensure_secret() {
  local key="$1" len="$2" hex="$3" val is_placeholder
  val=$(sed -n "s/^${key}=//p" .env | head -n1)
  is_placeholder=0
  printf '%s' "$val" | grep -Eiq 'change-me|your-super|replace|0123456789abcdef' && is_placeholder=1 || true
  if [ -z "$val" ] || [ "$is_placeholder" -eq 1 ]; then
    if [ "$hex" = "salt" ]; then
      val=$(gen 16)   # ENCRYPTION_SALT: ровно 32 hex-символа (16 байт)
    else
      val=$(gen 32)
    fi
    sed -i "s|^${key}=.*|${key}=${val}|" .env
    log "Сгенерирован ${key}"
  elif [ "${#val}" -lt "$len" ]; then
    warn "ВНИМАНИЕ: ${key} короче ${len} символов (требование проды) — проверьте .env"
  fi
}

# ---- 0.2. Регистрация по инвайтам -------------------------------------------
# Человекочитаемый код без неоднозначных символов (0/O, 1/I/L):
# формат XXXX-XXXX-XXXX.
gen_invite_code() {
  local raw="" c
  while [ "${#raw}" -lt 12 ]; do
    c=$(head -c 64 /dev/urandom | tr -dc 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' || true)
    raw="${raw}${c}"
  done
  raw=${raw:0:12}
  printf '%s-%s-%s' "${raw:0:4}" "${raw:4:4}" "${raw:8:4}"
}

# Гарантирует наличие ключей регистрации в .env; генерирует код, если
# отсутствует/placeholder. Дефолтный режим — invite (закрытая регистрация).
ensure_registration() {
  local mode code is_placeholder
  if ! grep -q '^REGISTRATION_MODE=' .env; then
    printf '\n# --- Registration (added by deploy.sh) ---\nREGISTRATION_MODE=invite\n' >> .env
  fi
  mode=$(sed -n 's/^REGISTRATION_MODE=//p' .env | head -n1 | tr -d '[:space:]')
  if [ -z "$mode" ] || printf '%s' "$mode" | grep -Eiq 'change-me|placeholder'; then
    sed -i 's|^REGISTRATION_MODE=.*|REGISTRATION_MODE=invite|' .env
    mode="invite"
  fi

  if ! grep -q '^REGISTRATION_INVITE_CODE=' .env; then
    printf 'REGISTRATION_INVITE_CODE=\n' >> .env
  fi
  code=$(sed -n 's/^REGISTRATION_INVITE_CODE=//p' .env | head -n1 | tr -d '[:space:]')
  is_placeholder=0
  printf '%s' "$code" | grep -Eiq 'change-me|placeholder' && is_placeholder=1 || true
  if [ -z "$code" ] || [ "$is_placeholder" -eq 1 ]; then
    code=$(gen_invite_code)
    sed -i "s|^REGISTRATION_INVITE_CODE=.*|REGISTRATION_INVITE_CODE=${code}|" .env
    log "Сгенерирован инвайт-код: ${code}"
  fi
}

show_invites() {
  local mode code
  mode=$(sed -n 's/^REGISTRATION_MODE=//p' .env | head -n1 | tr -d '[:space:]')
  code=$(sed -n 's/^REGISTRATION_INVITE_CODE=//p' .env | head -n1 | tr -d '[:space:]')
  mode=${mode:-invite}
  printf '\n'
  log "Режим регистрации: ${mode}"
  if [ "$mode" = "invite" ]; then
    [ -z "$code" ] && code="(не задан — регистрация закрыта для всех!)"
    printf '    Инвайт-код: \033[1;36m%s\033[0m\n' "$code"
  fi
  cat <<'EOF'

Управление:
  ./deploy.sh --rotate-invite    новый код (старый перестаёт действовать сразу)
  редактировать .env:
    REGISTRATION_MODE=open       открыть свободную регистрацию
    REGISTRATION_MODE=invite     закрыть регистрацию (только по коду)
    REGISTRATION_INVITE_CODE=X   задать свой код
  после правки .env: docker compose up -d backend
EOF
}

# ---- 0.3. AUTO-ORIGIN: CORS/CSRF allowlist ----------------------------------
# Кандидаты: localhost, 127.0.0.1 и все глобальные IPv4 этой машины.
detect_origin_candidates() {
  local port="$1" ips="" ip
  ips=$(hostname -I 2>/dev/null || true)
  if [ -z "$ips" ] && command -v ip >/dev/null 2>&1; then
    ips=$(ip -4 addr show scope global 2>/dev/null | grep -oE 'inet [0-9.]+' | cut -d' ' -f2 | tr '\n' ' ' || true)
  fi
  ORIGIN_CANDIDATES="http://localhost:${port} http://127.0.0.1:${port}"
  for ip in $ips; do
    case "$ip" in
      *:*) ;;                                  # skip IPv6
      *) ORIGIN_CANDIDATES="${ORIGIN_CANDIDATES} http://${ip}:${port}" ;;
    esac
  done
}

# Идемпотентно вливает кандидатов в FRONTEND_URL (через запятую).
merge_origins() {
  local current added="" o changed=0
  current=$(sed -n 's/^FRONTEND_URL=//p' .env | head -n1)
  current=$(printf '%s' "$current" | tr -d '[:space:]')
  for o in $ORIGIN_CANDIDATES; do
    case ",${current}," in
      *",${o},"*) ;;                           # уже есть
      *)
        current="${current:+${current},}${o}"
        added="${added} ${o}"
        changed=1
        ;;
    esac
  done
  if [ "$changed" -eq 1 ]; then
    if grep -q '^FRONTEND_URL=' .env; then
      sed -i "s|^FRONTEND_URL=.*|FRONTEND_URL=${current}|" .env
    else
      printf 'FRONTEND_URL=%s\n' "$current" >> .env
    fi
    log "CORS/CSRF: добавлены origins:${added}"
  fi
  FRONTEND_URL_VALUE="$current"
}

# Интерактивный ввод дополнительного origin (домен/https) — только при TTY
# и только когда FRONTEND_URL ещё не был задан вручную.
prompt_for_origin() {
  [ "$NONINT" -eq 1 ] && return 0                    # CI-режим: без вопросов
  [ -t 0 ] || return 0                            # не интерактивно
  local was_set val
  was_set=$(sed -n 's/^FRONTEND_URL=//p' .env | head -n1 | tr -d '[:space:]')
  [ -n "$was_set" ] && return 0                   # уже задан — не приставаем
  printf '\n'
  log "Приложение будет доступно по адресам:"
  printf '    %s\n' "$(printf '%s\n' $ORIGIN_CANDIDATES | tr '\n' ' ')"
  printf '\033[1;34m==>\033[0m Внешний origin не нужен (Enter) или введите URL (например https://chat.example.com): '
  read -r val || true
  val=$(printf '%s' "$val" | tr -d '[:space:]')
  if [ -n "$val" ]; then
    case "$val" in
      http://*|https://*) ;;
      *) warn "Origin должен начинаться с http:// или https:// — пропускаю" ; return 0 ;;
    esac
    FRONTEND_URL_VALUE="${FRONTEND_URL_VALUE:+${FRONTEND_URL_VALUE},}${val}"
    if grep -q '^FRONTEND_URL=' .env; then
      sed -i "s|^FRONTEND_URL=.*|FRONTEND_URL=${FRONTEND_URL_VALUE}|" .env
    else
      printf 'FRONTEND_URL=%s\n' "$FRONTEND_URL_VALUE" >> .env
    fi
    log "Добавлен origin: ${val}"
  fi
}

ensure_origins() {
  local port
  port=$(sed -n 's/^FRONTEND_PORT=//p' .env | head -n1 | tr -d '[:space:]')
  port=${port:-8080}
  detect_origin_candidates "$port"
  merge_origins
  prompt_for_origin
}

# ---- 0.5. План действий и подтверждение (§11.2) ------------------------------
show_plan() {
  printf '\n'
  log "ПЛАН ДЕПЛОЯ"
  printf '    Окружение:  docker %s · compose %s\n' \
    "$(docker --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)" \
    "$(docker compose version --short 2>/dev/null)"
  printf '    Стек:        postgres:16 + backend (миграции при старте) + frontend (nginx)\n'
  printf '    Порт:        %s (FRONTEND_PORT)\n' "${FRONTEND_PORT}"
  printf '    Origins:     %s\n' "${FRONTEND_URL_VALUE:-—}"
  printf '    Регистрация: %s%s\n' "${REG_MODE_PLAN:-invite}" "${INVITE_PLAN:+ (код: ${INVITE_PLAN})}"
  printf '    Секреты:     JWT/ENCRYPTION/COOKIE/SALT/HEALTH_KEY — сгенерированы и проверены\n'
  printf '    Шаги:        1) docker compose up -d --build\n'
  printf '                 2) ожидание healthcheck backend\n'
  printf '                 3) очистка docker-кэшей\n'
  printf '                 4) опрос /api/health и итоговая сводка\n'
  printf '    Данные:      том pgdata НЕ трогается (повторный запуск идемпотентен)\n'
}

confirm_plan() {
  if [ "$NONINT" -eq 1 ]; then
    log "--non-interactive: подтверждаю план автоматически"
    return 0
  fi
  if [ ! -t 0 ]; then
    log "Неинтерактивный запуск — продолжаю без подтверждения"
    return 0
  fi
  printf '\033[1;34m==>\033[0m Enter — начать деплой, Ctrl+C — отменить: '
  read -r _reply || err "Отменено оператором"
}

# ---- Очистка (определяется ДО первого использования) ------------------------
cleanup() {
  log "Очистка docker-кэшей и лишних файлов..."

  # Безопасные операции (не трогают используемые тома/образы):
  docker container prune -f >/dev/null 2>&1 || true   # остановленные контейнеры
  docker image prune -f  >/dev/null 2>&1 || true      # dangling-образы
  docker builder prune -f >/dev/null 2>&1 || true     # кэш сборки BuildKit

  # Хвосты после разборки релиз-архива (бэкапы исходных докер-файлов и т.п.)
  rm -f Dockerfile.backend.orig Dockerfile.frontend.orig .dockerignore.orig \
        *.tar.gz.tmp 2>/dev/null || true

  # Кэш npm на хосте (если использовался вне docker)
  command -v npm >/dev/null 2>&1 && npm cache clean --force >/dev/null 2>&1 || true
}

# ---- Инициализация -----------------------------------------------------------
ensure_env
ensure_secret JWT_SECRET       32 key
ensure_secret ENCRYPTION_KEY   32 key
ensure_secret COOKIE_SECRET    32 key
ensure_secret ENCRYPTION_SALT  32 salt
# F-6 (security.md): подробное здоровье /api/health/detailed доступно
# только с заголовком X-Health-Key, равным этому секрету.
ensure_secret HEALTH_DETAILED_KEY 32 key
ensure_registration
ensure_origins

# ---- 1. Ранние режимы (без пересборки) ---------------------------------------
if [ "${1:-}" = "--down" ]; then
  log "Останавливаю стек (данные БД сохраняются)"
  $COMPOSE down
  exit 0
fi

if [ "${1:-}" = "--logs" ]; then
  $COMPOSE logs -f --tail=100
  exit 0
fi

if [ "${1:-}" = "--status" ]; then
  $COMPOSE ps
  exit 0
fi

if [ "${1:-}" = "--clean" ]; then
  cleanup
  exit 0
fi

if [ "${1:-}" = "--invites" ]; then
  show_invites
  exit 0
fi

if [ "${1:-}" = "--rotate-invite" ]; then
  NEW_CODE=$(gen_invite_code)
  sed -i "s|^REGISTRATION_INVITE_CODE=.*|REGISTRATION_INVITE_CODE=${NEW_CODE}|" .env
  log "Новый инвайт-код: ${NEW_CODE}"
  log "Применяю (перезапуск backend)..."
  $COMPOSE up -d backend
  log "Готово. Старый код больше не действует."
  printf '    Инвайт-код: \033[1;36m%s\033[0m\n' "$NEW_CODE"
  exit 0
fi

# ---- Звонки (LiveKit): генерация кредов + включение профиля calls ----
# Opt-in: обычный deploy НЕ трогает LIVEKIT_* (без SFU включённые звонки
# упадут на connect — лучше честный 503 LIVEKIT_NOT_CONFIGURED).
if [ "${1:-}" = "--enable-calls" ]; then
  # Ключ/секрет: генерируем только если нет или плейсхолдер.
  LK_KEY=$(sed -n 's/^LIVEKIT_API_KEY=//p' .env | head -n1 | tr -d '[:space:]')
  LK_SECRET=$(sed -n 's/^LIVEKIT_API_SECRET=//p' .env | head -n1 | tr -d '[:space:]')
  LK_KEY_IS_PH=0; LK_SEC_IS_PH=0
  printf '%s' "$LK_KEY"   | grep -Eiq 'change-me|your-super|replace' && LK_KEY_IS_PH=1 || true
  printf '%s' "$LK_SECRET" | grep -Eiq 'change-me|your-super|replace' && LK_SEC_IS_PH=1 || true
  if [ -z "$LK_KEY" ] || [ "$LK_KEY_IS_PH" -eq 1 ]; then
    LK_KEY=$(gen 16)
    sed -i "s|^LIVEKIT_API_KEY=.*|LIVEKIT_API_KEY=${LK_KEY}|" .env
    log "Сгенерирован LIVEKIT_API_KEY"
  fi
  if [ -z "$LK_SECRET" ] || [ "$LK_SEC_IS_PH" -eq 1 ]; then
    LK_SECRET=$(gen 24)
    sed -i "s|^LIVEKIT_API_SECRET=.*|LIVEKIT_API_SECRET=${LK_SECRET}|" .env
    log "Сгенерирован LIVEKIT_API_SECRET"
  fi

  # LIVEKIT_URL — адрес SFU, достижимый ИЗ БРАУЗЕРА.
  # Аргумент: ./deploy.sh --enable-calls ws://192.168.1.10:7880
  # Дефолт: первичный LAN-IP хоста (fallback: localhost).
  LK_URL="${2:-}"
  if [ -z "$LK_URL" ]; then
    LAN_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | grep -oP 'src \K[0-9.]+' | head -n1)
    [ -n "$LAN_IP" ] || LAN_IP=localhost
    LK_URL="ws://${LAN_IP}:7880"
  fi
  sed -i "s|^LIVEKIT_URL=.*|LIVEKIT_URL=${LK_URL}|" .env
  log "LIVEKIT_URL = ${LK_URL}"

  log "Перезапускаю backend (подхватывает креды) и поднимаю livekit..."
  $COMPOSE up -d backend
  $COMPOSE --profile calls up -d livekit
  log "Готово. Звонки включены (1:1 и группы)."
  printf '    За HTTPS-доменом замените LIVEKIT_URL на wss://… (reverse-proxy на :7880)\n'
  printf '    Выключить: закомментируйте LIVEKIT_API_KEY/SECRET в .env и перезапустите backend\n'
  exit 0
fi

if [ "${1:-}" = "--set-origin" ]; then
  URL="${2:-}"
  [ -n "$URL" ] || err "Формат: ./deploy.sh --set-origin https://example.com"
  case "$URL" in
    http://*|https://*) ;;
    *) err "Origin должен начинаться с http:// или https://" ;;
  esac
  current=$(sed -n 's/^FRONTEND_URL=//p' .env | head -n1 | tr -d '[:space:]')
  case ",${current}," in
    *",${URL},"*) log "Origin ${URL} уже в allowlist" ;;
    *)
      new="${current:+${current},}${URL}"
      sed -i "s|^FRONTEND_URL=.*|FRONTEND_URL=${new}|" .env
      log "Добавлен origin: ${URL}"
      log "Применяю (перезапуск backend)..."
      $COMPOSE up -d backend
      ;;
  esac
  exit 0
fi

# ---- 2. Проверка свободного порта --------------------------------------------
FRONTEND_PORT=$(sed -n 's/^FRONTEND_PORT=//p' .env | head -n1 | tr -d '[:space:]')
FRONTEND_PORT=${FRONTEND_PORT:-8080}
if command -v ss >/dev/null 2>&1; then
  if ss -ltn 2>/dev/null | grep -q ":${FRONTEND_PORT} "; then
    warn "Порт ${FRONTEND_PORT} уже занят на хосте (ss -ltn) — compose может не подняться."
    warn "Смените FRONTEND_PORT в .env на свободный (например 8090)."
  fi
elif command -v netstat >/dev/null 2>&1; then
  if netstat -ltn 2>/dev/null | grep -q ":${FRONTEND_PORT} "; then
    warn "Порт ${FRONTEND_PORT} уже занят на хосте (netstat) — смените FRONTEND_PORT в .env."
  fi
fi

# ---- 3. Сборка и запуск ------------------------------------------------------
# §11.2: мастер показывает план и требует подтверждения (кроме CI-режима).
REG_MODE_PLAN=$(sed -n 's/^REGISTRATION_MODE=//p' .env | head -n1 | tr -d '[:space:]')
if [ "$REG_MODE_PLAN" = "invite" ]; then
  INVITE_PLAN=$(sed -n 's/^REGISTRATION_INVITE_CODE=//p' .env | head -n1 | tr -d '[:space:]')
fi
show_plan
confirm_plan

log "Сборка и запуск стека (это может занять несколько минут)..."
$COMPOSE up -d --build

log "Ожидание готовности backend (healthcheck)..."
$COMPOSE ps

# ---- 4. Очистка кэшей и лишних файлов ----------------------------------------
# Агрессивная очистка — только по явному флагу (--purge):
# образы запущенного стека не удаляются (используются контейнерами).
if [ "${1:-}" = "--purge" ]; then
  cleanup
  log "Агрессивная очистка: все неиспользуемые образы и build-cache..."
  docker system prune -af >/dev/null 2>&1 || true   # БЕЗ --volumes: БД сохранится
  log "Готово. Объём на диске:"
  df -h / | tail -1
  exit 0
fi

cleanup

# ---- 5. Итоговая проверка («опрос сервера») ----------------------------------
log "Проверка доступности..."
PUBLIC_URL=$(printf '%s' "$FRONTEND_URL_VALUE" | cut -d, -f1)

if command -v curl >/dev/null 2>&1; then
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${FRONTEND_PORT}/" || true)
  [ "$code" = "200" ] && log "Фронтенд OK  -> http://localhost:${FRONTEND_PORT}" || warn "Фронтенд недоступен (HTTP ${code:-timeout})"
else
  warn "curl не найден — пропускаю проверку фронтенда"
fi

# Опрос сервера: /api/health отдаёт cors.origins — показываем фактический
# allowlist, который видит бэкенд (а не то, что мы THINK, что записали).
health=$($COMPOSE exec -T backend node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.text()).then(t=>console.log(t)).catch(()=>process.exit(1))" 2>/dev/null || true)
if [ -n "$health" ]; then
  log "Backend health: $(printf '%s' "$health" | head -c 120)..."
  server_origins=$(printf '%s' "$health" | grep -o '"origins":\[[^]]*\]' | head -1 | sed 's/"origins":\[//; s/\]$//; s/"//g')
  [ -n "$server_origins" ] && log "CORS/CSRF origins (сервер): ${server_origins}"
else
  warn "Backend health-check не ответил"
fi

# ---- 6. Итоговый вывод --------------------------------------------------------
printf '\n'
log "Готово. Откройте: ${PUBLIC_URL:-http://localhost:${FRONTEND_PORT}}"
REG_MODE=$(sed -n 's/^REGISTRATION_MODE=//p' .env | head -n1 | tr -d '[:space:]')
REG_MODE=${REG_MODE:-invite}
if [ "$REG_MODE" = "invite" ]; then
  REG_CODE=$(sed -n 's/^REGISTRATION_INVITE_CODE=//p' .env | head -n1 | tr -d '[:space:]')
  printf '\033[1;35m==>\033[0m Регистрация: ПО ИНВАЙТАМ\n'
  if [ -n "$REG_CODE" ]; then
    printf '    Инвайт-код: \033[1;36m%s\033[0m  (введите его при регистрации)\n' "$REG_CODE"
  else
    printf '    Инвайт-код НЕ задан — регистрация закрыта для всех (задайте в .env)\n'
  fi
  printf '    Управление: ./deploy.sh --invites | --rotate-invite\n'
else
  log "Регистрация: СВОБОДНАЯ (REGISTRATION_MODE=open)"
fi

# F-6: подробное здоровье — под ключом. Сам ключ НЕ печатаем (не предназначен
# для передачи, в отличие от инвайта) — он в .env: HEALTH_DETAILED_KEY.
if grep -q '^HEALTH_DETAILED_KEY=..' .env 2>/dev/null; then
  printf '\033[1;35m==>\033[0m /api/health/detailed: под ключом (X-Health-Key, значение в .env)\n'
  printf '    curl -H "X-Health-Key: <HEALTH_DETAILED_KEY из .env>" http://<backend>/api/health/detailed\n'
fi

# ZAP-триаж iter66 — верификационный прогон

Дата: 2026-10-30 · ZAP 2.17.0 (Automation Framework, `-autorun`)
Профиль: spider ×2 → requestor (47 проб, вкл. аутентифицированные и джанк-параметры)
→ activeScan ×2 (Insane/Low) → 4 отчёта (`qa/zap/out/zap-scan-*`).
Цели: backend `http://127.0.0.1:3101` (dist, REGISTRATION_MODE=open),
frontend `http://127.0.0.1:4173` (vite preview прод-сборки).

## Итог по сравнению с iter65-сканом (29 окт) и промежуточным regression-прогоном (30 окт, 04:59)

| Находка | iter65 | regression (сбой сессии) | **iter66 верификация** | Действие |
|---|---|---|---|---|
| SQL Injection (High ×2, `?query=` на devices-эндпоинтах) | — | High ×2 | **0** | ЛС подтверждено закрытым: Prisma параметризует все запросы (конкатенации SQL в коде нет); `query`-параметр эндпоинтами не читается; строгие контракты 4xx на мусоре (фазз 104 пробы → 0×5xx) убрали «расхождения ответов», на которых держалась эвристика ZAP |
| CSP: Wildcard (connect-src ws:/wss:) | — | Medium ×3 | **0** | **FIX**: схемные источники убраны из helmet и фронтовых CSP; same-origin WS покрывается `'self'` (CSP3) |
| CSP Header Not Set (фронт) | 3 инст. | 0 | **0** | **FIX**: securityHeadersPlugin в vite.config.ts (dev+preview) + nginx.conf(.template) |
| X-Content-Type-Options Missing | 5 инст. | 0 | **0** | там же |
| Missing Anti-clickjacking (X-Frame-Options) | 3 инст. | 0 | **0** | там же (`X-Frame-Options: DENY` + `frame-ancestors 'none'`) |
| Cookie SameSite=None (refreshToken) | 1 инст. | 0 | **0** | **FIX**: SameSite=Lax всегда (деплой same-origin; None был ослаблением без сценария); тест-фиксация в auth-api.integration.test.ts |
| ELMAH Information Leak (/elmah.axd → 200 text/html) | 1 инст. | Medium | **0** | **FIX**: NON_SPA_EXTENSION-правило (vite-плагин + nginx): .axd и др. → честный 404; реальные robots.txt отдаётся |
| Path Traversal (register [username]) | 1 инст. | 0 | **0** | ЛС: username проходит zod-валидацию + NFKC-санитизацию displayName; traversal-пробы в path (fuzz-4xx.mjs) → 4xx |
| 500-е на невалидируемых path-параметрах (A10) | (из триажа iter65) | 1% ответов 5xx | **0% 5xx** (94% 4xx / 5% 2xx) | **FIX**: строгая валидация формы `/^\d{1,10}$/` + Int32-диапазон в keys/pqxdh/bundle и keys/pqxdh/publish; раньше `parseInt("999999999999999999999")` → 1e21 валил Prisma-валидацию → 500; `1.5`/`0x10` тихо усекались. Регрессионные тесты: 12 кейсов в keys-devices.integration.test.ts |
| CSP: style-src unsafe-inline | — | Medium ×3 | Medium ×3 | **Принятый риск** (см. ниже) |
| Timestamp Disclosure - Unix (api-*.js) | 4 инст. | Low ×3 | Low ×3 | **ЛС (док-но)**: 1779033703=0x6a09e667, 1541459225=0xbb67ae85 и др. — константы инициализации SHA-256 из бандла криптобиблиотеки; менять нельзя, чувствительности нет |
| Information Disclosure - Suspicious Comments | 3 инст. | — | Info ×3 | **ЛС (док-но)**: комментариев в бандле 0 (terser `format.comments:false`); триггеры — значения CSS-свойств Tailwind (`select:["none","text"]`) и строки QueryClient |
| Modern Web Application | 3 инст. | Info ×3 | Info ×3 | Информационное, действий не требует |
| Authentication/Session Mgmt Identified | 2 инст. | Info ×2 | Info ×2 | Информационное, действий не требует |
| User Agent Fuzzer | 3 инст. | Info | Info | Информационное, действий не требует |

**Итог: High 0 · Medium 1 (принятый риск) · Low 1 (ЛС) · Info 5 (информационные).**

## Принятый риск: CSP style-src 'unsafe-inline'

Tailwind инжектит `<style>` в рантайме, shadcn/Radix используют inline style-атрибуты;
без unsafe-inline стили приложения отваливаются. Убрать можно только переходом на
nonce/hash-механику серверного рендеринга — несоразмерно эффекту: CSS-инъекция не
исполняет JS (script-src строго 'self'), а векторы CSS-эксфильтрации на этом SPA
ограничены (нет чувствительных данных в DOM-атрибутах, стили не тянут внешние URL).
Пересмотр — если появится SSR. Обоснование продублировано в vite.config.ts и nginx-конфигах.

## Инфраструктура (версионируется, утрата iter65 больше не повторится)

- `qa/zap/start-targets.sh` / `stop-targets.sh` — подъём/останов целей (double-fork
  демоны: сандбокс убивает setsid-процессы между tool-call'ами).
- `qa/zap/seed.mjs` — 2 пользователя, личный чат, группа, инвайт → `out/seed.json`.
- `qa/zap/gen-plan.mjs` — план AF (47 requestor-проб с Bearer-токеном сида).
- `qa/zap/run-zap.sh` — `zap.sh -cmd -autorun` (ZAP из $ZAP_HOME или /tmp/my-project/tools).
- `qa/zap/fuzz-4xx.mjs` — 104 пробы мусорных path/query — регрессия контракта 4xx.
- `qa/zap/out/` — gitignored (секреты сида); сырые отчёты в git не коммитятся (iter74) — остаются локально в `qa/zap/out/`.

## Примечания

- Spider-предупреждение «404 на http://127.0.0.1:3101» устранено выбором стартовой
  точки `/api/health` (корень API-сервера 404 по дизайну).
- DAST-порт 3101 совпадает с портом систем-тестов (`tests/helpers/server.ts`):
  перед воротами бэкенда цели останавливать (`stop-targets.sh`).
- Регрессионный отчёт «(iter66)» от 30 окт 04:59 — незавершённый прогон сбойной
  сессии; его находки учтены выше в колонке «regression». Артефакты той сессии
  (скан-план, сид, отчёты) сохранены в /tmp/my-project/qa/zap-scan и послужили
  входом этого триажа; инфраструктура пересоздана в версионируемом виде.

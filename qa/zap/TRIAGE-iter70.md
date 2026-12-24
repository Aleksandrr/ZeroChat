# ZAP-триаж — iter70 (обновление зависимостей + вынос репо в корень), 2026-12-22

Скан: ZAP 2.17.0, Automation Framework, полный профиль (spider ×2 →
requestor 47 проб → passiveScan-wait → activeScan ×2 Insane/Low),
цели — backend `:3101` (prod-режим, `zerochat_dast`… фактически
`zerochat_live` DAST-конфиг) и frontend `:4173` (vite preview прод-сборки).
План: `qa/zap/out/zap-plan.yaml`; отчёты: локально (`qa/zap/out/`, в git не коммитятся).

Контекст: первый полный ZAP-прогон после обновления всех зависимостей
(december-2026) и выноса проекта в корень репозитория. Поверхность не
менялась — проверка того, что свежие версии не открыли регрессий.

## Сводка

| Risk | Кол-во | Изменение vs iter66 |
| --- | --- | --- |
| High | 1 | = (тот же класс ЛП) |
| Medium | 1 | = (принятый риск) |
| Low | 1 | = (ЛП) |
| Informational | 4 | = |
| 5xx-ответы | 0 % | = (2xx 21% / 4xx 78% на бэке; 2xx 96% на фронте) |

## Находки

| Находка | Risk | Вердикт |
| --- | --- | --- |
| SQL Injection ×4 (`?query=` на `/api/health/detailed`, `/api/keys/pqxdh/bundle/...`, `/api/chats/not-an-id/leave|read`) | High | **ЛС (false positive), класс тот же, что в iter66.** ZAP-эвристика «boolean condition manipulation» на JSON: `query`-параметр эндпоинтами НЕ читается. Эмпирическая проверка iter70: ответы `GET /api/health/detailed` без параметра и с `?query=query' AND '1'='1` байт-в-байт идентичны (вне timestamp). Prisma параметризует все запросы — конкатенаций SQL в коде нет. |
| CSP: style-src unsafe-inline ×3 | Medium | **Принятый риск (без изменений с iter66):** Tailwind runtime-стили; `script-src` строго `'self'`; пересмотр при SSR. Обоснование — TRIAGE-iter66. |
| Timestamp Disclosure — Unix ×3 | Low | **ЛС (как в iter66):** константы инициализации SHA-256 (0x6a09e667 и др.) из криптобандла в JS-ассетах. |
| Authentication Request Identified | Info | Информационная (стандартный признак формы логина). |
| Information Disclosure — Suspicious Comments ×4 | Info | **ЛС (iter66):** триггеры — CSS-значения Tailwind (`select:["none","text"]`) и строки QueryClient в минифицированном бандле; комментариев в бандле ноль (terser `comments:false`). |
| Modern Web Application | Info | Информационная. |
| User Agent Fuzzer | Info | Systemic-информационная. |

## Вывод

Регрессий нет: набор находок байт-в-байт совпадает с верифицированным
состоянием iter66 (High 0 реальных · Medium 1 принятый риск · Low 1 ЛС).
Поверхность после обновления зависимостей (fastify 5.12.10, prisma 7.10.1
+ effect-override, signal-wasm 0.109.1, livekit-client 2.26.3 и пр.)
и реструктуризации репозитория не изменилась.

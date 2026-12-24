# Применение ub-mode (рабочий режим изменений)

Статус:      выполняется итерацией #64 (2026-10-27); L3-согласование —
             директива владельца «github.com/unclebob/ub-mode. Давай применим»
Проблема:    Проект прошёл 60+ итераций с сильной культурой ворот (§2.2), но
             дисциплина «как именно делается каждое изменение» держалась на
             привычках, а не на сверяемом тексте: TDD-первичность для любого
             изменения (не только багфиксов), «чинить причину, а не прятать
             креш», «тестировать поведение, а не реализацию», идемпотентность
             операций и «один писатель» для shared state — явно нигде не
             зафиксированы. Инструментальные пороги апстрима (CRAP < 10,
             структурные клоны ≥ 0.8, мутационное тестирование) отсутствовали
             вовсе.
Предложение: Принять ub-mode (unclebob/ub-mode) как рабочий режим изменений:
             полный текст vendored в `docs/skills/ub-mode/SKILL.md`; принципы,
             отсутствующие в ядре свода, — §2.5 RULES.md; детерминированные
             ворота — Приложение Д (TS-эквиваленты crapper/dryer, mutator —
             периодический). Базлайны-рэтчеты фиксируют текущее состояние,
             дальнейшее — только вниз.
Охват:       Входит: vendored-скилл; §2.5 + Прил. Д (+строка в чек-лист §13,
             версия свода 1.5.0 build 6); `scripts/ub/` — complexity-report
             (zero-dep, TS API), ub-gates.sh (оркестратор), coverage-worst;
             базлайны; фикс якоря `skills/` → `/skills/` в .gitignore
             (неанкоренный паттерн глушил docs/skills/** — ровно мина, о
             которой предупреждает сам .gitignore). Не входит: мутационное
             тестирование (Stryker) — отдельная итерация по директиве;
             разбор найденного complexity-долга — последующие итерации
             (реестр ниже).
Риски:       Пороги по базлайну, а не по нулю: иначе ворота красные на
             легаси в первый же день и их отключат; рэтчет монотонно
             затягивается (послабление — L3). jscpd через `npx` с пином
             версии — воспроизводимо без devDep (§4), но первый запуск
             требует сеть. Coverage-сводка бэкенда требует живого PG.
Альтернативы: Перенос poteto-mode целиком (отклонено: ub-mode сам —
             редуцированная выжимка из него); писать свои правила с нуля
             (отклонено: дублирование готового, проверенного практикой);
             ничего не менять (отклонено директивой владельца).

## Маппинг ub-mode → RULES.md

Задача маппинга — не задублировать свод, а показать, что уже работает, и
добавить только пробелы. «Новое» = появилось в этой итерации (§2.5 / Прил. Д).

| Принцип ub-mode | Покрытие в своде |
|---|---|
| Laziness Protocol | §1.4 хирургичность правок, §1.7 YAGNI, §8.3 атомарность |
| Foundational Thinking | §3 типобезопасность; «форма данных раньше логики» — новое, §2.5 |
| TDD | §9.3 (багфиксы) → расширено на любое изменение логики, §2.5 |
| Redesign From First Principles | новое, §2.5 |
| Attack the Premise | новое, §2.5 |
| Subtract Before You Add | §1.7 + практика iter60/63 (удаление мёртвого кода) |
| Outcome-Oriented Execution | §1.8 обратимость, §2.1 структура итерации |
| Build the Lever | §13 «повторяемое — скриптами»; `scripts/ub/*` — рычаги этой итерации |
| Model the Domain | §3 (запрет незаконных значений), термины — `/docs/tz.md` |
| Boundary Discipline | §3.3 границы доверия (zod на всех входах) |
| Type System Discipline | §3.1–3.6 |
| Make Operations Idempotent | новое, §2.5 (актуально: WS-команды, доставка, миграции) |
| Separate Before Serializing Shared State | новое, §2.5 (актуально: WS + IndexedDB, мульти-вкладочность) |
| Fix Root Causes | новое явное, §2.5 |
| Sequence Work into Verifiable Units | §1.8, §2.1 |
| Test Behavior, Not Implementation | новое общее, §2.5 (раньше — только §9.2 system-уровень) |
| Crapper (CRAP < 10) | новый гейт: Прил. Д, complexity-рэтчет |
| Dryer (клоны ≥ 0.8) | новый гейт: Прил. Д, jscpd-рэтчет |
| Mutator | новое, периодический deep-check по директиве, Прил. Д |
| Refactoring | §2.5: закрепить поведение → изменить структуру → доказать |
| Keep a Log | §5.7 worklog.md — уже супер-сет требования |
| Guard the Context Window | процесс агента (сабагенты, саммари) |
| Worktree Cleanup | §2.5 + практика QA-чистки конца итераций |
| Commit and Push | §8.1/8.3 + §2.5 «почему / что / чем доказано» |

## Детерминированные ворота

Запуск: `bash scripts/ub/ub-gates.sh` (complexity + duplication, секунды);
`--full` — со сводкой покрытия (прогон тестов с `--coverage`, бэкенду нужен PG).

1. **complexity** (`complexity-report.mjs`, zero-dep — TypeScript API из
   node_modules фронтенда): цикломатическая сложность каждой функции
   fe+be (тесты/генерёнка/тип-декларации исключены). Гейт: максимум ≤
   рэтчета из `baselines/complexity.json`; функции > 10 — долг (отчёт).
   Новый код итерации — сразу < 10.
2. **duplication** (jscpd, пин версии в скрипте, отчёт в
   `scripts/ub/reports/jscpd/`): доля дублированных строк ≤ рэтчета из
   `baselines/duplication.json`.
3. **coverage** (`coverage-worst.mjs` по `coverage-summary.json`): файлы
   ниже 70% строк — в отчёт итерации; рост дыр против базлайна — красный.

CRAP-привязка: CRAP = comp² × (1 − cov)³ + comp; при высоком покрытии базы
CRAP → comp, поэтому пер-итерационно гейт ведёт сложность, а полный CRAP
считается вручную при разборе функций из топ-отчёта.

## Реестр complexity-долга

Функции сложнее 10 — кандидаты на разбиение или покрытие в ближайших
итерациях; каждая закрытая позиция затягивает рэтчет. Полный отчёт:
`node scripts/ub/complexity-report.mjs frontend/src backend/src` (JSON —
`scripts/ub/reports/complexity.json`, не коммитится).

## Базлайн итерации #64 (рэтчеты)

Замер после вычистки воскрешённых мёртвых файлов (см. ниже), 2026-10-27:

| Ворота | Значение | Рэтчет (только вниз) |
|---|---|---|
| complexity | 4799 функций fe+be (без тестов); долг >10 — 161; максимум **78** | max ≤ 78 |
| duplication | **2.84%** (105 клонов, 2706 из 95344 строк) | ≤ 2.84% |
| coverage | бэ **38.5%** строк · фе **19.4%** строк | рост дыр — красный |

Топ-10 complexity-долга (разбивать/покрывать):

| # | comp | Функция |
|---|------|---------|
| 1 | 78 | fe hooks/chat/ws-incoming-message.ts:47 processIncomingMessage |
| 2 | 73 | fe hooks/chat/ws-command-event.ts:53 processCommandEvent |
| 3 | 56 | be ws/handler/permissions.ts:30 checkPermission |
| 4 | 47 | fe components/chat/ChatHeader.tsx:35 ChatHeader |
| 5 | 47 | be ws/handler/handlers/multi-device-handlers.ts:31 handleMultiDeviceMessage |
| 6 | 45 | fe components/chat/MessageBubble.tsx:57 MessageBubble |
| 7 | 45 | fe hooks/chat/group-message-handler.ts:33 processGroupMessage |
| 8 | 42 | be ws/handler/index.ts:212 handleMessage |
| 9 | 34 | be ws/handler/handlers/group-handlers.ts:24 handleGroupMessage |
| 10 | 32 | fe components/settings/StorageSettingsPanel.tsx:45 StorageSettingsPanel |

Coverage, «cover the uncovered» (непокрытая ЛОГИКА, не компоненты —
UI-компоненты на 0% покрыты живым E2E по дизайну пирамиды §9.2):
fe contexts/group-call-signaling.ts (52 строк), hooks/file-upload-processing.ts
(92), hooks/use-devices.ts (81), hooks/use-contacts.ts, hooks/use-chat-mute.ts,
contexts/signal-key-publish.ts, ws-token-refresh.ts и др. — кандидаты на
unit-покрытие следующих итераций; полный список —
`node scripts/ub/coverage-worst.mjs frontend/coverage backend/coverage`.

Мутационное тестирование (mutator-направление): ВЫПОЛНЕНО итерацией #67
(2026-10-30, директива владельца) — Stryker 10.1.1, инфраструктура
`scripts/ub/mutation-run.sh` + рэтчет `baselines/mutation.json`; бэ
70.6%/покрытый 89.6%, фе lib/signal крипто-ядро 51.4%/77.3%; находки и
реестр долга — `docs/project/mutation-iter67.md`.
Пер-итерационно НЕ запускается (дорого: сотни прогонов suite).

ДОЛГ-РЕЕСТР #67 → #68 (директива «Занимаемся fe-долгом», 2026-11-01):
закрыты позиции fe реестра — signal-skdm (был 0%, 68 мутантов; +10
тестов, попутно найден и закрыт ДЕДЛОК operationQueue — вложенный
enqueue в createSenderKeyDistribution/exportSenderKeyDistribution/
encryptGroupMessageOp вешал весь сигнальный конвейер навсегда),
signal-crypto (+10: failure-аккаунтинг, persist-гарды, TOFU-хук),
core/pqxdh (+22 с RFC 5869-оракулом), core/x3dh (+21 с реальным
Ed25519), core/kyber (+12, пин FIPS 203 констант), utils/
bundle-converter (+7; тест переименован под скоуп `signal-*`).
Новые цифры покрытого скора — в baselines/mutation.json (#68) и
сводке ворклога. Остались вне быстрого скоупа: be jwt DB-API (131
no-cov — покрыто интеграцией), avatar-at-rest backfill (55 no-cov),
keystore (25 выживших — частично эквивалентные).

## Находка итерации: контаминация коммита iter63 снапшотами платформы

При прогоне ворот итерации #64 обнаружено расхождение HEAD (15fe580) с
заявленными воротами iter63 («бэ 315/315, фе 619/619, lint 0»): реально
бэ собирал 342 теста с 3 падениями по 404, фе-линт давал 20 ошибок.
Причина: механизм платформенных снапшотов вкатил в коммит iter63 файлы,
удалённые ранее (двойная сверка по git-истории каждого файла):

- fe: `hooks/use-theme.ts` (удалён iter52), signal-worker-кластер ×4
  (удалён iter60, −1040 строк), `services/favorites.ts`, `services/sync/`
  ×3, `hooks/use-sync.ts`, `lib/utils/date.ts` — все без импортёров;
- be: `routes/keys-sender-keys.ts`, `routes/sync.ts`, `services/sync.ts`,
  `routes/storage.ts`, `services/chat-favorites.ts` — расрегистрированы,
  файлов не было в заявке iter63, но они выжили/вернулись;
- be-тесты: `api.integration.test.ts` вернулся в до-iter63 виде (3 теста
  бились в удалённые роуты).

Вычищено в #64 (L3-завершение уже одобренных директив iter52/60/63):
удалены 14 мёртвых единиц (−3288 строк), 3 устаревших теста убраны,
квота-тест перенесён на сервисный уровень (+4, `services/__tests__/
storage-quota.test.ts`); F-7 (участие в чате) живёт на WS-пути —
multi-device-handlers.ts, SECURITY-комментарий. Остаток:
`frontend/src/types/websocket.ts` (625 строк) воскрешён, но ЖИВ
(4 импортёра) — встал восьмым в WARN §1.11; возможное дублярирование
типов с `types/ws-events.ts` — кандидат на разбор (duplication-ворота
отслеживают).


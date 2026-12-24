# План 005 — Рефакторинг UI

> **Статус:** закрыт полностью (фазы A–F; последняя — F, итерация #53,
> build 19). Фаза A закрыта (итерация #46, build 12): 9 примитивов
> + alert-dialog унифицированы, один фокус-паттерн на все контролы.
> Фаза B закрыта (итерация #47): шкала радиусов + правило в @theme,
> warning-токен + AA-контрасты destructive, магические px → spacing-шкала,
> design.md формализован.
> Фаза C закрыта (итерация #48, build 14): 12 div[role=button] → нативная
> семантика (button/label+radio/оверлей+сиблинг), ~25 access.*-имён для
> icon-only кнопок, role=status на спиннерах, единый focus-visible-ринг,
> jsx-a11y strict в error, живой E2E + VLM на 7 экранах.
> Фаза D закрыта (итерация #49, build 15): FormField-примитив на всех
> формах (Label+control+error role=alert+hint), ширины диалогов по типам
> (форма md / просмотр lg / список 2xl) + багфикс мобильных полей
> (max-w без sm:-префикса перебивал margin через tw-merge),
> AlertDialogFooter везде (Отмена → Подтвердить, destructive последняя),
> самописный модал GroupChatInfo → Dialog, загрузки = Loader2+текст+
> disabled (mr-2 у иконок вычищен — gap-2 в примитивах), 344 стилевых
> isMobile-тернарника → CSS `lg:` (брейкпоинт 768 согласован с
> useIsMobile; структурные swap'ы — JS). Правила — docs/project/design.md.
> Фаза E1 закрыта (итерация #50, build 16): 18 файлов вложений на
> словаре (Attachment* ×6, FileSend* ×3, file-send-modes, DragDrop,
> GalleryViewer, рекордеры, upload-хуки, media-resolver; allowlist
> 78 → 60), 153 ключа attachments.*/gallery.*, formatBytes → Intl
> («кБ/МБ/Б» ru-RU), конкатенации → интерполяция/плюрализация,
> ru-features-attachments.ts (§1.11-сплит).
> Фаза E2 закрыта (итерация #51, build 17): 23 файла чат-хуков/сервисов
> и звонков на словаре (hooks/chat ×6, use-chat-mute, useGroupParticipants,
> useMessageActions, Call/GroupCall контексты+оверлеи, livekit, reconnect,
> сервисы calls/contacts/devices/user/notifications; allowlist 60 → 35;
> было 173 ESLint-нарушения), +91 ключ ядра (call.*/ws.*/notifications.*/
> messages.*) + 11 фич (groupInfo-тосты, mute.remaining); мёртвый код
> удалён (services/favorites.ts, services/sync/); НАЙДЕН И ЗАКРЫТ F2-баг:
> тосты реконнекта не работали в боевом worker-режиме (USE_SHARED_WORKER)
> — проводка ws-reconnect-toasts.ts; перенесены в ядро common.error/
> chatList.groupFallback/dialogs.membersCount (заодно tPlural-грамматика
> «N участников»); API-фолбэки сервисов унифицированы на errors.*.
> Фаза E3 закрыта (итерация #52, build 18): allowlist → 0 (35 → 0, файл
> удалён) — весь прод-код на словаре. 22 прод-файла (12 чат-компонентов +
> 4 настройки + MobileNavigation + offline-indicator + 3 роута +
> device-storage): меню чата/сообщения/участников, бабл (правка/удаление/
> реакции/цитирование), панель уведомлений (45 строк), safety numbers
> (панель+диалог), папки, 404, мобильная навигация; +134 ключа в двух
> новых чанках ru-features-chat.ts/ru-features-settings.ts (§1.11) +
> notFound.* в ядро (404 без beforeLoad); тесты исключены из правила
> паттерном (§6.4 регулирует строки интерфейса; тесты ассертят значения
> словаря/Intl и русские тестовые данные) — не списком; заодно: Б2-пропуски
> (text-orange-500 → destructive; purple/blue-иконки ролей → токены),
> «Скопировано!»/«Скопировано» унифицированы (F-кандидат), formatStorageBytes
> → Intl, мёртвый use-theme.ts удалён (0 импортёров).
> Фаза F закрыта (итерация #53, build 19): чипы мьюта/DND/мелодий/звука
> чата — тач-таргеты min-h-11/lg:min-h-10 + единый фокус-ринг (находки
> VLM #49); видео-токены --color-video-speaking/muted/warning (фикс.
> яркие акценты всегда-чёрной поверхности звонков; bg-neutral-900 →
> bg-black, green/red-400 → токены; CallOverlay accept → bg-success);
> Б2-пропуски: SettingsDialog/FileSendDialog/SyncProgress/AttachmentPreview
> (green-500/green-600/purple/blue/gray → success/primary/warning/muted);
> ре-стек «Звук в этом чате» (мобайл: чипы под текстом — подзаголовок
> не усекается); инфо-панель группы на мобайле: пункт меню «Информация
> о чате» + кнопка X (была недостижима); скриншот-диф до/после +
> анимации (fade-in подтверждён видеозаписью) + контраст-скрипт
> (видео-пары 9.2/8.4/7.0/13.3:1); ЭТАЛОН/урок: тач-таргеты min-h
> проверять на vite preview — dev-сервер отдаёт base после lg:.
> **План 005 закрыт полностью (фазы A–F, итерации #46–#53).**
> **Источник:** директива владельца 2026-09-20: «Рефакторинг UI! Пройдись
> по всему проекту, посмотри гайдлайны из rules.md и составляем план
> рефакторинга! Много моделей прикладывали руку, получилось криво-косо.
> Надо подтянуть! Особенно поля, окошки и кнопки».
> **Правила:** §6.1 (референсы), §6.2 (токены, один смысл = один
> компонент), §6.3 (a11y WCAG 2.2 AA), §6.4 (i18n), §6.5 (плотный текст),
> §1.11 (файлы ≤ 500 строк).

## 0. Метод аудита

Прогон по всему `src/components/` (116 файлов) + `src/index.css` +
сборка: классификация примитивов по поколениям, греп-паттерны
(role="button" на div, aria-label, focus-visible, native confirm/alert,
магические размеры), атрибуция бандла по sourcemap, эмпирическая
проверка скомпилированного CSS (брейкпоинты, утилиты, варианты).
P0-находки (регрессии миграции TW3→TW4 и нативные диалоги) уже закрыты
в итерации #43 — план начинается с P1.

## 1. Найденные проблемы (по приоритету)

### P1 — два поколения shadcn-примитивов

`src/components/ui/` смешивает два несовместимых стиля:

| Поколение | Файлы | Стиль |
|---|---|---|
| Старое (forwardRef) | alert-dialog, avatar, button, card, checkbox, context-menu, input, label, scroll-area, separator — 10 | `forwardRef`, `displayName`, focus-visible ring-2, `h-10 px-4` |
| Новое (data-slot) | dialog, dropdown-menu, popover, progress, radio-group, select, sheet, sidebar-core, skeleton, tabs, textarea, tooltip — 12 | function-компоненты, `data-slot`, `focus:outline-hidden`, `rounded-xs` |

Следствия: разные фокус-стили у кнопки в диалоге и в дропдауне (визуально
разный контур фокуса), разная высота контролов (input h-10 против
select h-9*), alert-dialog — самописная копия (357 строк) рядом с
radix-примитивами. *select на новом стиле.

### P2 — токены: радиусы и цвета

- Радиусы размазаны: rounded-full ×116, rounded-md ×82, rounded-lg ×70,
  rounded-sm ×8, rounded-xl ×7, rounded-2xl ×5, rounded-xs ×3 — без
  правила «какой радиус для чего» (§6.2). `--radius-xl/2xl/xs` в @theme
  не определены — используются дефолты TW4 вперемешку с кастомными.
- Токен-нарушения: `text-red-500` вместо `text-destructive`
  (MessageInput:381 — в тёмной теме неправильный красный), жёлтые
  `text-yellow-400`/`fill-yellow-400` для избранного (ContactItem,
  SyncInviteDialog `text-yellow-500`) — вне токенов.
- Магические размеры: `w-[300px]` ×14, `h-[200px]` ×8, `h-[150px]` ×8,
  `w-[240px]` ×5 и ещё ~20 уникальных px-значений.

### P3 — a11y (§6.3)

- focus-visible явным образом покрыт в 1 из 55 файлов чат-области —
  клавиатурная навигация по ленте/вложениям держится только на Radix.
- 12 `role="button"` на div/span (MediaListDialog, ContactItem ×2,
  FolderManagementDialog, SettingsDialog, AttachmentImage,
  GroupChatCreateDialog, ChatMessages, FileSendSelectStep, NewChatDialog,
  QuotePreview) — где можно, заменить на `<button>`; где семантика другая
  (выбор ячейки) — `role="option"`/`gridcell`.
- Icon-only кнопки без aria-label: send в MessageInput, скачивание в
  MediaListDialog ×2, «...» в ContactItem (частично закрыто в #43).
- `ContactItem`: дублированный aria-label на аватаре и строке (два
  tab-stop на одно действие).

### P4 — консистентность форм (поля/окошки/кнопки)

- Смешаны `label`-элементы и компонент `Label` (ContactEditDialog
  переведён на Label в #43; FolderManagementDialog, SettingsDialog —
  raw `<label>`).
- Кнопки загрузки: где-то `<Loader2>` + текст «Сохранение...», где-то
  только спиннер; `disabled` в состоянии загрузки не везде.
- Диалоги: 4 разные ширины (sm:max-w-md / max-w-2xl / sm:max-w-lg /
  sm:max-w-2xl) и 3 паттерна футера — унифицировать по типу диалога
  (форма / подтверждение / просмотр).
- `isMobile ? 'h-11 w-11' : 'h-10 w-10'` (MessageInput и др.) — JS-
  респонсив вместо CSS-брейкпоинтов (теперь, после починки @theme,
  можно утилитами).

### P5 — §6.5 плотность текста

- Остатки allowlist (77 файлов) содержат англ./рус. строки вне словаря:
  Attachment* (6), FileSend* (3), чат-хуки/сервисы, GroupCall,
  SettingsDialog-область, MobileNavigation, offline-indicator,
  CallContext/GroupCallContext — батчи 5–7 i18n.
- Self-describing описания диалогов («Управление вашими контактами и
  адресной книгой» — удалено в #43; проверить остальные: SettingsDialog,
  ProfileModal уже лаконичны, FolderManagementDialog — нет).

## 2. Фазы (каждая — отдельная итерация с воротами 2.2 + Vision QA 2.4)

### Фаза A — унификация примитивов (2 итерации)

A1. Обновить старые 10 примитивов до актуального shadcn-стиля
(data-slot, function-компоненты, `focus-visible:ring` → единый
`focus:outline-hidden` паттерн нового поколения). Совместимо с Radix,
API сохранить (className-пропы не меняются) — компоненты-потребители
не требуют правок.
A2. alert-dialog: заменить самописную копию на @radix-ui/react-alert-
dialog (готовый примитив), сохранить экспортируемые имена —
ConfirmDialog и все потребители не меняются. Проверить фокус-ловушку и
Esc вручную (Vision QA).

Выход: один стиль фокуса/высоты/скругления на все контролы.

### Фаза B — токены (1 итерация)

B1. Зафиксировать в `@theme` полную шкалу радиусов (`--radius-xs…
--radius-2xl`) и правило употребления: full — аватары/иконки-кнопки,
md — инпуты/кнопки, lg — карточки/диалоги, xl/2xl — бабблы сообщений.
Заменить нестандартные rounded-* на ближайший токен.
B2. `text-red-500` → `text-destructive`; жёлтый избранного →
`--color-warning` (добавить токен + тёмную пару); сверить контраст
§6.3 (4.5:1) по всем парам.
B3. Магические px-размеры → стандартная шкала spacing (w-72/w-80/h-48/
h-52) или осмысленные семантические утилиты (`@utility media-thumb`).

Выход: `docs/project/design.md` формализован (§6.1/§6.2 закрыты).

### Фаза C — a11y-проход (1 итерация)

C1. role="button"-div → button/option по семантике; убрать дубли
tab-stop (ContactItem).
C2. aria-label на все icon-only кнопки; `aria-live` для спиннеров
загрузки диалогов.
C3. Клавиатурный проход по чат-области: Tab/Enter/Escape по ленте,
вложениям, меню сообщения; видимый фокус на кастомных интерактивных
элементах (focus-visible:ring).
C4. Прогон eslint-plugin-jsx-a11y в warn→error режиме + ручной чек-лист
WCAG 2.2 AA на 5 ключевых экранах (логин, список, чат, контакты,
настройки).

### Фаза D — формы и диалоги (1 итерация)

D1. Единый `FormField`-паттерн (Label + control + error slot) на
react-hook-form-экранах; Label-компонент везде.
D2. Токены диалогов: ширины по типу (форма — sm:max-w-md, список —
max-w-2xl), футер — DialogFooter везде, деструктивная кнопка —
последняя справа, порядок Tab: Отмена → Подтвердить.
D3. Состояния загрузки: `<Loader2/> + текст + disabled` единообразно.
D4. JS-респонсив (isMobile-тернарники) → CSS-брейкпоинты.

### Фаза E — i18n батчи 5–7 (3 итерации, продолжение §6.4)

E1 (батч 5): Attachment* + FileSend* + MediaRecordButton (вложения).
E2 (батч 6): чат-хуки/сервисы + GroupCall + CallContext.
E3 (батч 7): SettingsDialog-область + MobileNavigation +
offline-indicator + остатки. Цель: allowlist → 0, правило для всех.

### Фаза F — Vision QA-полировка (0.5 итерации)

Скриншот-диф ключевых экранов до/после (light+dark, mobile 375px +
desktop 1280px), проверка анимаций открытия/закрытия, фокус-контуров,
контраста. Обновить `docs/project/design.md` скриншот-эталонами.

## 3. Риски и порядок

- Фазы A→B→C→D последовательны (B зависит от A — единые примитивы; D
  зависит от B — токены). E не зависит — можно interleaving.
- Каждая фаза < 500 строк на файл (§1.11), ворота 2.2 + бюджет §10.2
  (сплит словаря даёт запас ~4 KB на батчи E).
- Реакт-пиннинг (19.2.8) и vite-пиннинг (7.3.6) пересматриваются при
  закрытии блокеров (typescript-eslint ≥7.1; rolldown advanceChunks).

## 4. Что уже сделано в итерации #43 (контекст)

P0 закрыты: мёртвый поиск ContactList, сломанный debounce
ContactAddDialog, native confirm/alert ×6, TW4-регрессии (брейкпоинты,
animate-in, dark-вариант, safe-area, глобальный transition), англ.
строки примитивов, i18n батч 4 (контакты+синк), ConfirmDialog-компонент.

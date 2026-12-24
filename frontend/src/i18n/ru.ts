/**
 * Словарь интерфейса ZeroChat — композиция типов (RULES.md §6.4, план 004).
 *
 * ЕДИНСТВЕННОЕ место кириллических строк UI. Компоненты обращаются к
 * ключам через `t()` / `tPlural()` из `@/i18n` — хардкод строк в
 * компонентах запрещён и ловится ESLint-правилом
 * `local/no-cyrillic-outside-dictionary`.
 *
 * Сплит-итерация бюджета §10.2 (1.1.1 build 10): словарь разделён на
 * ядро (eager-граф: main/contexts/lib/services/hooks) и фичи (ленивые
 * роуты). Этот файл — ТОЛЬКО типы: пересечение даёт полный словарь для
 * типизации t(), не втягивая runtime-значения features в initial-чанк.
 *
 * Соглашения:
 *  - ключи плоские, точечные, `имяЭкрана.элемент[.деталь]`;
 *  - параметры интерполяции — `{имя}` (см. t());
 *  - плюрализация — формы `{ one, few, many }` через Intl.PluralRules;
 *  - ключи добавляются только вместе с использованием — мёртвые ключи
 *    запрещены (проверяется тестом словаря).
 */

import type { ruCore } from './ru-core';
import type { ruFeatures } from './ru-features';
import type { ruFeaturesAttachments } from './ru-features-attachments';
import type { ruFeaturesAuth } from './ru-features-auth';
import type { ruFeaturesChat } from './ru-features-chat';
import type { ruFeaturesSettings } from './ru-features-settings';

/**
 * Полный словарь (тип). Runtime-значения живут в ru-core.ts (initial)
 * и чанках фич (ленивые, регистрация через registerMessages).
 */
export type Dictionary =
  typeof ruCore & typeof ruFeatures & typeof ruFeaturesAttachments & typeof ruFeaturesAuth &
  typeof ruFeaturesChat & typeof ruFeaturesSettings;

export type { CoreDictionary } from './ru-core';
export type { FeaturesDictionary } from './ru-features';
export type { FeaturesAttachmentsDictionary } from './ru-features-attachments';
export type { FeaturesAuthDictionary } from './ru-features-auth';
export type { FeaturesChatDictionary } from './ru-features-chat';
export type { FeaturesSettingsDictionary } from './ru-features-settings';

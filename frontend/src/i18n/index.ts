/**
 * Минимальный типизированный i18n без зависимостей (RULES.md §6.4,
 * план 004): `t()` поверх плоского словаря + Intl для дат/чисел.
 *
 * react-i18next отклонён планом 004: продукт моноязычный, вес ради
 * одного языка — YAGNI; пересмотр при появлении второго языка.
 *
 * Сплит-итерация бюджета §10.2 (1.1.1 build 10): словарь разделён на
 * ЯДРО (eager-граф: даты/присутствие/ошибки API/валидация) и ФИЧИ
 * (экраны и диалоги). Фичи регистрируются ленивыми чанками роутов через
 * `registerMessages()` (см. register-features.ts) — t() остаётся
 * синхронным, initial-чанк не несёт тексты экранов.
 */

import type { Dictionary } from './ru';
import { ruCore } from './ru-core';

export type { Dictionary } from './ru';
export type { CoreDictionary } from './ru-core';
export type { FeaturesDictionary } from './ru-features';
export type { FeaturesAttachmentsDictionary } from './ru-features-attachments';
export type { FeaturesAuthDictionary } from './ru-features-auth';
export type { FeaturesChatDictionary } from './ru-features-chat';
export type { FeaturesSettingsDictionary } from './ru-features-settings';

export type TranslationKey = keyof Dictionary;

/** Строковые ключи (для t()) — всё, что не plural-формы. */
type StringKeyOf<T> = {
  [K in keyof T]: T[K] extends string ? K : never;
}[keyof T];

/** Ключи с plural-формами (для tPlural()). */
type PluralKeyOf<T> = {
  [K in keyof T]: T[K] extends PluralForms ? K : never;
}[keyof T];

export type StringKey = StringKeyOf<Dictionary>;
export type PluralKey = PluralKeyOf<Dictionary>;

/** Формы русского множественного числа (Intl.PluralRules: one/few/many). */
export interface PluralForms {
  one: string;
  few: string;
  many: string;
}

export type TranslateParams = Readonly<Record<string, string | number>>;
type DictEntry = string | PluralForms;
type DictChunk = Readonly<Record<string, DictEntry>>;

/** Локаль продукта. Единственная точка смены языка, когда он появится. */
export const LOCALE = 'ru-RU';

/**
 * Runtime-реестр словаря. Ядро загружается сразу; фичи дописываются
 * ленивыми чанками (registerMessages). «Словарь целиком» нужен только
 * тестам — там register-features импортируется явно.
 */
const dict: Record<string, DictEntry> = { ...ruCore };

/**
 * Регистрация словарного чанка (вызывается из ленивых чанков роутов —
 * register-features.ts). Идемпотентен: повторная регистрация перезапишет
 * те же значения.
 */
export function registerMessages(chunk: DictChunk): void {
  Object.assign(dict, chunk);
}

const PARAM_RE = /\{(\w+)\}/g;

/**
 * Перевод по ключу с интерполяцией `{параметр}`.
 *
 * Неизвестный ключ типами исключён; на случай рантайм-аномалии
 * (ключ фичи запрошен до регистрации её чанка) возвращается сам ключ —
 * фейл-безопасно для UI, в dev-режиме пишется предупреждение.
 */
export function t(key: StringKey, params?: TranslateParams): string {
  const entry = dict[key];
  if (entry === undefined) {
    if (import.meta.env.DEV) {
      console.warn(`[i18n] ключ «${key}» не зарегистрирован (чанк фичи не загружен?)`);
    }
    return interpolate(key, params);
  }
  const template = typeof entry === 'string' ? entry : key;
  return interpolate(template, params);
}

/**
 * Перевод с плюрализацией: форма выбирается через Intl.PluralRules
 * (средства локализации платформы — §6.4), `{count}` доступен как
 * параметр, доп. параметры — как в t().
 */
export function tPlural(
  key: PluralKey,
  count: number,
  params?: TranslateParams,
): string {
  const forms = dict[key] as PluralForms | undefined;
  if (forms === undefined) {
    if (import.meta.env.DEV) {
      console.warn(`[i18n] ключ «${key}» не зарегистрирован (чанк фичи не загружен?)`);
    }
    return interpolate(key, { count, ...params });
  }
  const category = new Intl.PluralRules(LOCALE).select(count);
  const template =
    (category === 'one' && forms.one) ||
    (category === 'few' && forms.few) ||
    forms.many;
  return interpolate(template, { count, ...params });
}

function interpolate(template: string, params?: TranslateParams): string {
  if (!params) return template;
  return template.replace(PARAM_RE, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

// Даты и числа (§6.4) — в '@/lib/datetime': автотаймзоны, TTL-кэш детекта,
// кэш Intl-форматтеров и составные сценарии UI (лента, список чатов,
// присутствие). Здесь остаётся только словарь и выбор форм множественного.

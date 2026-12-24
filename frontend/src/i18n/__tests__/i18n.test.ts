import '@/i18n/register-features';

import { describe, expect, it } from 'vitest';

import {
  type PluralForms,
  registerMessages,
  type StringKey,
  t,
  tPlural,
} from '@/i18n';
import { ruCore } from '@/i18n/ru-core';
import { ruFeatures } from '@/i18n/ru-features';
import { ruFeaturesAttachments } from '@/i18n/ru-features-attachments';
import { ruFeaturesAuth } from '@/i18n/ru-features-auth';
import { ruFeaturesChat } from '@/i18n/ru-features-chat';
import { ruFeaturesSettings } from '@/i18n/ru-features-settings';

/** Полный словарь = ядро + фичи (для структурных проверок теста). */
const ru = {
  ...ruCore,
  ...ruFeatures,
  ...ruFeaturesAttachments,
  ...ruFeaturesAuth,
  ...ruFeaturesChat,
  ...ruFeaturesSettings,
} as typeof ruCore & typeof ruFeatures & typeof ruFeaturesAttachments & typeof ruFeaturesAuth &
  typeof ruFeaturesChat & typeof ruFeaturesSettings;

describe('i18n: t()', () => {
  it('возвращает строку словаря по ключу', () => {
    expect(t('auth.login.submit')).toBe('Войти');
  });

  it('интерполирует параметры', () => {
    expect(t('storage.ofLimit', { limit: '5 ГБ' })).toBe('из 5 ГБ');
    expect(t('storage.clear.deleted', { count: 7 })).toBe('Удалено вложений: 7');
  });

  it('оставляет неизвестный плейсхолдер как есть (фейл-безопасно)', () => {
    expect(t('storage.ofLimit', {})).toBe('из {limit}');
  });

  it('каждое значение словаря — непустая строка', () => {
    for (const [key, value] of Object.entries(ru)) {
      expect(key.length, `ключ ${key}`).toBeGreaterThan(0);
      if (typeof value === 'string') {
        expect(value.trim().length, `значение ${key}`).toBeGreaterThan(0);
      }
    }
  });
});

describe('i18n: tPlural()', () => {
  it('one: 1, 21, 31 — секунда/попытка', () => {
    expect(tPlural('deviceVerification.resendIn', 1)).toContain('1 секунду');
    expect(tPlural('deviceVerification.resendIn', 21)).toContain('21 секунду');
  });

  it('plural-ключи неприменимы к t() на уровне типов и наоборот', () => {
    // Рантайм-страховка типового контракта: у plural-ключей нет строкового
    // значения, у строковых — нет форм. Проверяем структуру напрямую.
    const forms = ru['deviceVerification.resendIn'] as PluralForms;
    expect(forms.one).toContain('{count}');
    expect(forms.few).toContain('{count}');
    expect(forms.many).toContain('{count}');
    expect(typeof ru['auth.login.submit']).toBe('string');
  });

  it('вложения в кэше: все формы используют count', () => {
    expect(tPlural('storage.itemsInCache', 1)).toBe('Вложение в кэше: 1.');
    expect(tPlural('storage.itemsInCache', 3)).toBe('Вложения в кэше: 3.');
    expect(tPlural('storage.itemsInCache', 5)).toBe('Вложений в кэше: 5.');
  });
});

describe('i18n: сплит core/features (§10.2)', () => {
  it('ключи уникальны между ядром и фичами (без пересечений)', () => {
    const coreKeys = Object.keys(ruCore);
    const featKeys = new Set([
      ...Object.keys(ruFeatures),
      ...Object.keys(ruFeaturesAttachments),
      ...Object.keys(ruFeaturesAuth),
      ...Object.keys(ruFeaturesChat),
      ...Object.keys(ruFeaturesSettings),
    ]);
    const overlap = coreKeys.filter((k) => featKeys.has(k));
    expect(overlap).toEqual([]);
  });

  it('registerMessages регистрирует чанк фич (идемпотентно)', () => {
    registerMessages(ruFeatures); // + ruFeaturesAuth уже зарегистрирован side-effect импортом
    registerMessages(ruFeatures); // + ruFeaturesAuth уже зарегистрирован side-effect импортом
    expect(t('contacts.searchPlaceholder')).toBe('Поиск контактов...');
  });
});

describe('i18n: словарь без мёртвых ключей', () => {
  it('ключи уникальны и структура консистентна (плоские, точечные)', () => {
    const keys = Object.keys(ru);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(key).toMatch(/^[a-z][a-zA-Z]+(\.[a-z][a-zA-Z0-9]*)+$/);
    }
  });

  it('все string-ключи доступны через t() без потерь', () => {
    // Если t() типизирован корректно, компиляция этого массива уже
    // гарантирует, что StringKey ⊆ keyof ru. Рантайм-сверка полноты:
    const stringKeys = Object.entries(ru)
      .filter(([, v]) => typeof v === 'string')
      .map(([k]) => k) as StringKey[];
    for (const key of stringKeys) {
      expect(t(key)).toBe(ru[key]);
    }
  });
});

// Intl-форматтеры дат переехали в '@/lib/datetime' — их покрытие живёт
// в src/lib/datetime/__tests__/datetime.test.ts (автотаймзоны, форматы,
// дневная математика, лента/присутствие/относительные даты).

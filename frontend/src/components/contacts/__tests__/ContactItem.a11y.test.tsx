/**
 * ContactItem a11y regression tests (план 005 фаза C1, RULES.md §6.3).
 *
 * Covers:
 *   1. Один tab-stop на строку: аватар декоративен (aria-hidden, без
 *      tabIndex), контент-строка — настоящая <button> с доступным именем.
 *   2. Кнопка меню «...» имеет имя «Действия с контактом» (не «Открыть
 *      чат» — старый баг вводил в заблуждение скринридеры).
 *   3. Клик по строке-кнопке вызывает onSelect.
 *   4. Звезда избранного объявляется текстом (информация не только
 *      цветом, §6.3).
 *
 * NOTE: @testing-library/react недоступен в песочнице — рендер через
 * react-dom/client с act(), как в AvatarField/MobileFolderTabs тестах.
 */
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContactItem } from '../ContactItem';

// React 19: ручной act() требует явного opt-in окружения.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- Radix DropdownMenu в jsdom не открываем: мокаем триггер-обёртки ------
vi.mock('@/components/ui/dropdown-menu', async () => {
  const react = await import('react');
  const mk = () =>
    ({ children }: { children?: React.ReactNode }) =>
      react.createElement(react.Fragment, null, children);
  return {
    DropdownMenu: mk(),
    DropdownMenuContent: mk(),
    DropdownMenuItem: mk(),
    DropdownMenuSeparator: mk(),
    DropdownMenuTrigger: mk(),
  };
});

const contact = {
  id: 'u1',
  username: 'bob',
  displayName: 'Боб Марли',
  isFavorite: true,
  addedAt: Date.now(),
  updatedAt: Date.now(),
} as Parameters<typeof ContactItem>[0]['contact'];

const noop = vi.fn();

/** Рендерит ContactItem в изолированный host; возвращает DOM и рут. */
async function renderContact(): Promise<{ host: HTMLElement; root: Root | null }> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(host);
    root.render(
      <ContactItem
        contact={contact}
        onSelect={noop}
        onEdit={noop}
        onDelete={noop}
        onToggleFavorite={noop}
      />,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { host, root: root as unknown as Root };
}

describe('ContactItem a11y (план 005 C1)', () => {
  beforeEach(() => {
    noop.mockClear();
  });

  afterEach(async () => {
    // jsdom body cleanup: тесты сами снимают руты ниже
    document.body.innerHTML = '';
  });

  it('аватар декоративен: aria-hidden, вне tab-порядка, без role=button', async () => {
    const { host } = await renderContact();

    const avatar = host.querySelector('.h-10.w-10');
    expect(avatar).not.toBeNull();
    expect(avatar?.getAttribute('aria-hidden')).toBe('true');
    expect(avatar?.getAttribute('tabindex')).toBeNull();
    expect(avatar?.getAttribute('role')).toBeNull();
  });

  it('строка — настоящая button с доступным именем «Открыть чат с …»', async () => {
    const { host } = await renderContact();

    const row = host.querySelector('button[aria-label*="Открыть чат с"]');
    expect(row).not.toBeNull();
    expect(row?.tagName).toBe('BUTTON');
    // один tab-stop контента строки + одна кнопка меню «...»
    const tabstops = host.querySelectorAll('button, [tabindex="0"]');
    expect(tabstops.length).toBe(2);
  });

  it('клик по строке вызывает onSelect(id)', async () => {
    const { host } = await renderContact();

    const row = host.querySelector('button[aria-label*="Открыть чат с"]') as HTMLButtonElement;
    await act(async () => {
      row.click();
    });
    expect(noop).toHaveBeenCalledWith('u1');
  });

  it('звезда избранного имеет aria-label (информация не только цветом)', async () => {
    const { host } = await renderContact();

    const star = host.querySelector('svg[aria-label]');
    expect(star?.getAttribute('aria-label')).toBe('Избранный контакт');
  });

  it('кнопка меню «...» названа «Действия с контактом»', async () => {
    const { host } = await renderContact();

    const menu = host.querySelector('button[aria-label="Действия с контактом"]');
    expect(menu).not.toBeNull();
  });
});

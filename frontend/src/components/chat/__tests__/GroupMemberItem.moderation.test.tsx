/**
 * GroupMemberItem moderation UI tests (итерация #56).
 *
 * Проверяет разделение прав в меню участника группы:
 *   - canChangeRoles (только OWNER) → пункты смены роли;
 *   - canRemove (OWNER/ADMIN/MODERATOR по лестнице) → пункт исключения;
 *   - MODERATOR видит ТОЛЬКО исключение (роли — прерогатива владельца);
 *   - MEMBER не видит меню действий над другими вовсе.
 *
 * NOTE: @testing-library/react недоступен в песочнице — рендер через
 * react-dom/client с act() (паттерн ContactItem.a11y.test.tsx).
 */
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { GroupMemberItem } from '../GroupMemberItem';

// React 19: ручной act() требует явного opt-in окружения.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- Radix DropdownMenu в jsdom не открываем: рендерим содержимое --------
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

const member = {
  userId: 'u-member',
  username: 'bob',
  displayName: 'Боб',
  role: 'MEMBER' as const,
  joinedAt: new Date().toISOString(),
};

const noop = vi.fn();

async function renderMember(props: Partial<Parameters<typeof GroupMemberItem>[0]>): Promise<{ host: HTMLElement; root: Root | null }> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(host);
    root.render(
      <GroupMemberItem
        participant={member}
        isCurrentUser={false}
        isAdmin={false}
        canChangeRoles={false}
        canRemove={false}
        onRoleChange={noop}
        onRemove={noop}
        {...props}
      />,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { host, root: root as unknown as Root };
}

function text(host: HTMLElement): string {
  return host.textContent ?? '';
}

async function cleanup(root: Root | null, host: HTMLElement) {
  await act(async () => {
    root?.unmount();
  });
  host.remove();
}

describe('GroupMemberItem — модерационное меню (итерация #56)', () => {
  it('OWNER: и смена ролей, и исключение', async () => {
    const { host, root } = await renderMember({ canChangeRoles: true, canRemove: true });
    const t = text(host);
    expect(t).toContain('Назначить админом');
    expect(t).toContain('Назначить модератором');
    expect(t).toContain('Удалить из группы');
    await cleanup(root, host);
  });

  it('MODERATOR: только исключение — роли не трогает', async () => {
    const { host, root } = await renderMember({ canChangeRoles: false, canRemove: true });
    const t = text(host);
    expect(t).not.toContain('Назначить админом');
    expect(t).not.toContain('Назначить модератором');
    expect(t).not.toContain('Понизить до участника');
    expect(t).toContain('Удалить из группы');
    await cleanup(root, host);
  });

  it('MEMBER (без прав): меню действий над участником не рендерится', async () => {
    const { host, root } = await renderMember({});
    const t = text(host);
    expect(t).not.toContain('Удалить из группы');
    expect(t).not.toContain('Назначить админом');
    // «Действия с участником» — aria-label триггера; без прав триггера нет.
    expect(host.querySelector('button[aria-label="Действия с участником"]')).toBeNull();
    await cleanup(root, host);
  });

  it('своя карточка: доступна даже без прав (плашка «Это вы»)', async () => {
    const { host, root } = await renderMember({ isCurrentUser: true });
    expect(text(host)).toContain('Это вы');
    await cleanup(root, host);
  });
});

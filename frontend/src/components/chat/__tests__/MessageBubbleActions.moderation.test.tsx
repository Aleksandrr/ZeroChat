/**
 * MessageBubbleActions moderation tests (итерация #56).
 *
 * Проверяет видимость удаления в контекстном меню сообщения:
 *   - своё сообщение → «Удалить» (как раньше);
 *   - чужое + canModerateDelete → «Удалить для всех» (модерация);
 *   - чужое без прав → пункта удаления нет.
 *
 * NOTE: рендер через react-dom/client с act() (паттерн
 * ContactItem.a11y.test.tsx) — @testing-library/react недоступен.
 */
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MessageBubbleActions } from '../MessageBubbleActions';

// React 19: ручной act() требует явного opt-in окружения.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/ui/context-menu', async () => {
  const react = await import('react');
  return {
    ContextMenuItem: ({ children }: { children?: React.ReactNode }) =>
      react.createElement('div', { 'data-testid': 'ctx-item' }, children),
    ContextMenuSeparator: () => react.createElement('hr'),
  };
});

vi.mock('@radix-ui/react-popover', async () => {
  const react = await import('react');
  const mk = () =>
    ({ children }: { children?: React.ReactNode }) =>
      react.createElement(react.Fragment, null, children);
  return {
    Root: mk(),
    Trigger: mk(),
    Portal: mk(),
    Content: mk(),
  };
});

const user = { id: 'me', username: 'me' } as Parameters<typeof MessageBubbleActions>[0]['user'];

function makeMessage(senderId: string) {
  return {
    id: 'm1',
    chatId: 'c1',
    senderId,
    content: 'hello',
    createdAt: new Date().toISOString(),
    reactions: [],
  } as unknown as Parameters<typeof MessageBubbleActions>[0]['message'];
}

const noop = vi.fn();

async function renderActions(props: Partial<Parameters<typeof MessageBubbleActions>[0]>): Promise<{ host: HTMLElement; root: Root | null }> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(host);
    root.render(
      <MessageBubbleActions
        message={makeMessage('someone-else')}
        user={user}
        isOwn={false}
        onReact={noop}
        onReply={noop}
        onCopy={noop}
        onForward={noop}
        onPin={noop}
        onDelete={noop}
        onEdit={noop}
        {...props}
      />,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { host, root: root as unknown as Root };
}

function deleteLabels(host: HTMLElement): string[] {
  // Пункты удаления содержат иконку Trash2 + текст; ищем по маркеру
  // testid и фильтруем те, где есть слово «Удалить».
  return Array.from(host.querySelectorAll('[data-testid="ctx-item"]'))
    .map(el => el.textContent ?? '')
    .filter(t => t.includes('Удалить'));
}

async function cleanup(root: Root | null, host: HTMLElement) {
  await act(async () => {
    root?.unmount();
  });
  host.remove();
}

describe('MessageBubbleActions — модерационное удаление (итерация #56)', () => {
  afterEach(() => {
    noop.mockClear();
  });

  it('чужое сообщение без прав: пункта удаления нет', async () => {
    const { host, root } = await renderActions({ canModerateDelete: false });
    expect(deleteLabels(host)).toHaveLength(0);
    await cleanup(root, host);
  });

  it('чужое сообщение + canModerateDelete: пункт «Удалить для всех»', async () => {
    const { host, root } = await renderActions({ canModerateDelete: true });
    const labels = deleteLabels(host);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain('Удалить для всех');
    await cleanup(root, host);
  });

  it('своё сообщение: пункт «Удалить» (без модерационной пометки)', async () => {
    const { host, root } = await renderActions({ isOwn: true, message: makeMessage('me') });
    const labels = deleteLabels(host);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain('Удалить');
    expect(labels[0]).not.toContain('для всех');
    await cleanup(root, host);
  });
});

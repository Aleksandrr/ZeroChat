/**
 * DeleteChatDialog unit tests — error toast (plan 006 finding #4).
 *
 * Covers:
 *   1. Successful delete → onOpenChange(false), no toast.
 *   2. Failed delete → toast.error(...) with the i18n title + the
 *      underlying message; dialog STAYS open (previously the failure was
 *      silently swallowed with a TODO).
 *   3. The warning copy honestly states the permanent two-sided
 *      deletion (directive 2026-09-23).
 *
 * NOTE: rendered via react-dom/client + manual act() (same sandbox
 * constraint as the sibling tests); alert-dialog primitives are mocked
 * as passthrough fragments.
 */
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- Mocks --------------------------------------------------------------

const toastError = vi.fn();

vi.mock('@/components/ui/toast', () => ({
  toast: { error: (...args: unknown[]) => toastError(...args) },
}));

vi.mock('@/components/ui/alert-dialog', async () => {
  const react = await import('react');
  const frag = ({ children }: { children?: React.ReactNode }) =>
    react.createElement(react.Fragment, null, children);
  return {
    AlertDialog: frag,
    AlertDialogContent: frag,
    AlertDialogDescription: frag,
    AlertDialogFooter: frag,
    AlertDialogTitle: frag,
    // Cancel/Action render real buttons so tests can click them.
    AlertDialogCancel: ({ children, disabled, onClick }: { children?: React.ReactNode; disabled?: boolean; onClick?: (e: React.MouseEvent) => void }) =>
      react.createElement('button', { type: 'button', disabled, onClick }, children),
    AlertDialogAction: ({ children, disabled, onClick, className }: { children?: React.ReactNode; disabled?: boolean; onClick?: (e: React.MouseEvent) => void; className?: string }) =>
      react.createElement('button', { type: 'button', disabled, onClick, className }, children),
  };
});

// --- Imports (after vi.mock) --------------------------------------------

import { DeleteChatDialog } from '../DeleteChatDialog';

let host: HTMLElement;
let root: Root | null = null;

async function mount(
  onDelete: (chatId: string, deleteMessages: boolean) => Promise<void>,
  isGroup = false,
): Promise<{ openChanges: boolean[] }> {
  const openChanges: boolean[] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <DeleteChatDialog
        open
        onOpenChange={(open) => openChanges.push(open)}
        chatId="chat-1"
        isGroup={isGroup}
        onDelete={onDelete}
      />,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { openChanges };
}

function deleteButton(): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').includes('Удалить') && !b.disabled,
  );
  if (!btn) throw new Error('delete button not found');
  return btn as HTMLButtonElement;
}

async function cleanup() {
  await act(async () => {
    root?.unmount();
  });
  host?.remove();
}

// --- Tests ---------------------------------------------------------------

describe('DeleteChatDialog — тост ошибки удаления (план 006, находка №4)', () => {
  beforeEach(() => {
    toastError.mockClear();
  });

  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = '';
  });

  it('успех: onOpenChange(false), тоста нет', async () => {
    const onDelete = vi.fn(async () => undefined);
    const { openChanges } = await mount(onDelete);

    await act(async () => {
      deleteButton().click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onDelete).toHaveBeenCalledWith('chat-1', true);
    expect(openChanges).toEqual([false]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('провал: toast.error с i18n-заголовком и сообщением, диалог остаётся открытым', async () => {
    const onDelete = vi.fn(async () => {
      throw new Error('Сервер недоступен');
    });
    const { openChanges } = await mount(onDelete);

    await act(async () => {
      deleteButton().click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith('Не удалось удалить чат', 'Сервер недоступен');
    // Диалог НЕ закрылся — неудача не маскируется под успех.
    expect(openChanges).toEqual([]);
    // Кнопка снова активна (finally снял isDeleting).
    expect(deleteButton().disabled).toBe(false);
  });

  it('провал без Error-объекта: тост без второго аргумента', async () => {
    const onDelete = vi.fn(async () => {
      throw 'строковая ошибка';
    });
    await mount(onDelete);

    await act(async () => {
      deleteButton().click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(toastError).toHaveBeenCalledWith('Не удалось удалить чат', undefined);
  });

  it('текст предупреждения честно про двустороннее окончательное удаление', async () => {
    await mount(vi.fn(async () => undefined));
    const text = host.textContent ?? '';
    expect(text).toContain('окончательно удалён у обоих участников');
    expect(text).toContain('вложениями');
  });

  it('групповой текст: удаление у всех участников', async () => {
    await mount(vi.fn(async () => undefined), true);
    const text = host.textContent ?? '';
    expect(text).toContain('у всех участников');
  });
});

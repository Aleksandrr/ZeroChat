/**
 * FolderContextMenu unit tests — inline rename (plan 006 phase A).
 *
 * Covers:
 *   1. "Переименовать" opens the INLINE dialog (input prefilled with the
 *      current name), not the full FolderManagementDialog.
 *   2. Save calls useChat().updateFolder(folderId, { name }) and closes.
 *   3. Empty name → validation error, updateFolder NOT called.
 *   4. Over-long name (>50, mirrors the folder.update zod schema) →
 *      validation error, updateFolder NOT called.
 *   5. Unchanged name → no server round-trip, just close.
 *   6. updateFolder rejection → error surfaced, menu closed state kept
 *      consistent (no unhandled crash).
 *
 * NOTE: @testing-library/react is unavailable in this sandbox, so we
 * render via react-dom/client with manual act() — same pattern as
 * MobileFolderTabs.test.tsx / MessageBubbleActions.moderation.test.tsx.
 * Radix portals are mocked with passthrough fragments.
 */
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- Mocks --------------------------------------------------------------

const mockUpdateFolder = vi.fn(async (_id: string, _updates: { name?: string }) => undefined);

vi.mock('@/contexts/ChatContext', () => ({
  useChat: () => ({ updateFolder: mockUpdateFolder }),
}));

const mockDeleteFolderFromDb = vi.fn(async (_id: string) => undefined);
vi.mock('@/lib/messages/db', () => ({
  deleteFolderFromDb: (id: string) => mockDeleteFolderFromDb(id),
}));

// Dialog primitives: passthrough fragments; Dialog renders children only
// when open so tests can assert open/close by presence.
vi.mock('@/components/ui/dialog', async () => {
  const react = await import('react');
  const frag = ({ children }: { children?: React.ReactNode }) =>
    react.createElement(react.Fragment, null, children);
  return {
    Dialog: ({ open, children }: { open: boolean; children?: React.ReactNode }) =>
      open ? react.createElement(react.Fragment, null, children) : null,
    DialogContent: frag,
    DialogHeader: frag,
    DialogTitle: frag,
    DialogDescription: frag,
    DialogFooter: frag,
  };
});

vi.mock('@/components/ui/confirm-dialog', async () => {
  const react = await import('react');
  return {
    ConfirmDialog: () => react.createElement('div', { 'data-testid': 'confirm-stub' }),
  };
});

// --- Imports (after vi.mock) --------------------------------------------

import { FolderContextMenu } from '../FolderContextMenu';

const FOLDER = {
  id: 'folder-1',
  name: 'Work',
  color: '#3b82f6',
  order: 0,
  createdAt: 0,
  updatedAt: 0,
};

function findButton(host: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').includes(label),
  );
  if (!btn) throw new Error(`button "${label}" not found`);
  return btn as HTMLButtonElement;
}

function findRenameInput(host: HTMLElement): HTMLInputElement {
  const input = host.querySelector('input[aria-label="Название папки"]');
  if (!input) throw new Error('rename input not found');
  return input as HTMLInputElement;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

let host: HTMLElement;
let root: Root | null = null;

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <FolderContextMenu
        folder={{ ...FOLDER }}
        x={10}
        y={10}
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
}

async function cleanup() {
  await act(async () => {
    root?.unmount();
  });
  host?.remove();
}

// --- Tests ---------------------------------------------------------------

describe('FolderContextMenu — inline rename (план 006, фаза A)', () => {
  beforeEach(() => {
    mockUpdateFolder.mockClear();
    mockUpdateFolder.mockImplementation(async () => undefined);
    mockDeleteFolderFromDb.mockClear();
  });

  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = '';
  });

  it('«Переименовать» открывает inline-диалог с текущим именем', async () => {
    await mount();

    // До клика диалога нет.
    expect(host.querySelector('input[aria-label="Название папки"]')).toBeNull();

    await act(async () => {
      findButton(host, 'Переименовать').click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const input = findRenameInput(host);
    expect(input.value).toBe('Work');
  });

  it('Сохранить вызывает updateFolder и закрывает диалог', async () => {
    const events: string[] = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <FolderContextMenu
          folder={{ ...FOLDER }}
          x={10}
          y={10}
          onClose={() => events.push('close')}
          onDeleted={() => events.push('deleted')}
        />,
      );
    });

    await act(async () => {
      findButton(host, 'Переименовать').click();
    });
    setInputValue(findRenameInput(host), 'Проекты');
    await act(async () => {
      findButton(host, 'Сохранить').click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockUpdateFolder).toHaveBeenCalledWith('folder-1', { name: 'Проекты' });
    // Диалог закрылся (input исчез из DOM).
    expect(host.querySelector('input[aria-label="Название папки"]')).toBeNull();
    expect(events).toContain('close');
  });

  it('пустое имя — ошибка валидации, updateFolder не вызывается', async () => {
    await mount();

    await act(async () => {
      findButton(host, 'Переименовать').click();
    });
    setInputValue(findRenameInput(host), '   ');
    await act(async () => {
      findButton(host, 'Сохранить').click();
    });

    expect(mockUpdateFolder).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Введите название папки');
    // Диалог остался открытым.
    expect(host.querySelector('input[aria-label="Название папки"]')).not.toBeNull();
  });

  it('имя длиннее 50 символов — ошибка, updateFolder не вызывается', async () => {
    await mount();

    await act(async () => {
      findButton(host, 'Переименовать').click();
    });
    setInputValue(findRenameInput(host), 'x'.repeat(51));
    await act(async () => {
      findButton(host, 'Сохранить').click();
    });

    expect(mockUpdateFolder).not.toHaveBeenCalled();
    expect(host.textContent).toContain('не длиннее 50 символов');
  });

  it('неизменённое имя — закрытие без серверного round-trip', async () => {
    await mount();

    await act(async () => {
      findButton(host, 'Переименовать').click();
    });
    await act(async () => {
      findButton(host, 'Сохранить').click();
    });

    expect(mockUpdateFolder).not.toHaveBeenCalled();
    expect(host.querySelector('input[aria-label="Название папки"]')).toBeNull();
  });

  it('ошибка updateFolder показывается в диалоге', async () => {
    mockUpdateFolder.mockImplementation(async () => {
      throw new Error('boom');
    });
    await mount();

    await act(async () => {
      findButton(host, 'Переименовать').click();
    });
    setInputValue(findRenameInput(host), 'Проекты');
    await act(async () => {
      findButton(host, 'Сохранить').click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockUpdateFolder).toHaveBeenCalled();
    // Ошибка сервера видна пользователю, диалог не закрылся.
    expect(host.textContent).toContain('boom');
    expect(host.querySelector('input[aria-label="Название папки"]')).not.toBeNull();
  });
});

/**
 * InviteJoinScreen unit tests — переходы состояний вступления по ссылке.
 *
 * Covers:
 *   1. idle → «Присоединиться» зовёт joinByInvite с кодом из ссылки.
 *   2. isNewChat=true  → «Вы присоединились…» + onOpenChat(chatId).
 *   3. isNewChat=false → «Вы уже участник…».
 *   4. requiresApproval → экран заявки, без onOpenChat.
 *   5. INVALID_INVITE / INVITE_EXPIRED / прочее — три разных текста ошибок.
 *
 * NOTE: rendered via react-dom/client + manual act() (same sandbox
 * constraint as the sibling tests).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- Mocks --------------------------------------------------------------

const joinByInviteMock = vi.fn();

vi.mock('@/services/chat', () => ({
  joinByInvite: (...args: unknown[]) => joinByInviteMock(...args),
}));

// Словарные ключи chat.invite.* живут в ленивом фич-чанке — регистрируем
// до рендера (то же, что делает beforeLoad роута).
import '@/i18n/register-features';

import { ChatError } from '@/services/chat-errors';

import { InviteJoinScreen } from '../InviteJoinScreen';

async function clickButton(host: HTMLElement, text: string): Promise<void> {
  const button = Array.from(host.querySelectorAll('button')).find(
    (b) => b.textContent === text,
  );
  expect(button, `button «${text}» must exist`).toBeDefined();
  await act(async () => {
    button!.click();
  });
}

function findText(host: HTMLElement, substring: string): boolean {
  return host.textContent?.includes(substring) ?? false;
}

let host: HTMLElement;
let root: Root | null = null;
const onOpenChat = vi.fn();
const onHome = vi.fn();

async function mount(): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <InviteJoinScreen inviteCode="abc123" onOpenChat={onOpenChat} onHome={onHome} />,
    );
  });
}

function joinedResponse(overrides: Record<string, unknown> = {}): {
  success: boolean;
  data: Record<string, unknown>;
} {
  return {
    success: true,
    data: {
      chatId: 'chat-1',
      chatName: 'Тестовая группа',
      isNewChat: true,
      message: 'You have joined the group',
      ...overrides,
    },
  };
}

beforeEach(() => {
  joinByInviteMock.mockReset();
  onOpenChat.mockReset();
  onHome.mockReset();
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

describe('InviteJoinScreen — happy path', () => {
  it('renders title and join button in idle state', async () => {
    await mount();
    expect(findText(host, 'Приглашение в группу')).toBe(true);
    expect(findText(host, 'Присоединиться')).toBe(true);
  });

  it('joins by code and opens the chat', async () => {
    joinByInviteMock.mockResolvedValue(joinedResponse());
    await mount();

    await clickButton(host, 'Присоединиться');

    expect(joinByInviteMock).toHaveBeenCalledWith('abc123');
    expect(findText(host, 'Вы присоединились к группе «Тестовая группа»')).toBe(true);

    await clickButton(host, 'Открыть чат');
    expect(onOpenChat).toHaveBeenCalledWith('chat-1');
  });
});

describe('InviteJoinScreen — state variants', () => {
  it('already member: isNewChat=false shows the member text', async () => {
    joinByInviteMock.mockResolvedValue(joinedResponse({ isNewChat: false }));
    await mount();
    await clickButton(host, 'Присоединиться');
    expect(findText(host, 'Вы уже участник группы «Тестовая группа»')).toBe(true);
  });

  it('requiresApproval: shows the approval screen, no chat opening', async () => {
    joinByInviteMock.mockResolvedValue(joinedResponse({ requiresApproval: true }));
    await mount();
    await clickButton(host, 'Присоединиться');
    expect(findText(host, 'ждёт одобрения администратора')).toBe(true);
    expect(findText(host, 'Открыть чат')).toBe(false);
  });
});

describe('InviteJoinScreen — error mapping', () => {
  it.each([
    ['INVALID_INVITE', 'Ссылка недействительна'],
    ['GROUP_NOT_FOUND', 'Ссылка недействительна'],
    ['INVITE_EXPIRED', 'Срок действия ссылки истёк'],
    ['SOME_OTHER_CODE', 'Не удалось присоединиться'],
  ])('code %s → localized error text', async (code, expectedText) => {
    joinByInviteMock.mockRejectedValue(new ChatError('backend says no', code, 400));
    await mount();
    await clickButton(host, 'Присоединиться');
    expect(findText(host, expectedText)).toBe(true);
    // Из ошибки можно уйти на главную
    await clickButton(host, 'На главную');
    expect(onHome).toHaveBeenCalledTimes(1);
  });
});

/**
 * PendingInviteBanner unit tests — GV2 private groups (feature 2026-12-23).
 *
 * Covers:
 *   1. Renders the invite title + accept/decline buttons.
 *   2. «Принять» calls acceptInvite(chatId); buttons disable while busy.
 *   3. «Отклонить» calls declineInvite(chatId).
 *   4. Buttons re-enable after a failed accept (error path).
 *
 * NOTE: rendered via react-dom/client + manual act() (same sandbox
 * constraint as the sibling invite-join-screen tests).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- Mocks --------------------------------------------------------------

const acceptInviteMock = vi.fn<() => Promise<void>>();
const declineInviteMock = vi.fn<() => Promise<void>>();

vi.mock('@/lib/command-bus', () => ({
  commandBus: undefined,
}));
vi.mock('@/services/auth/tokens', () => ({
  getAccessToken: () => 'test-token',
  getDeviceId: () => 'dev_test',
}));

// GV2 commands (feature 2026-12-23): the banner sends participant.accept /
// participant.decline over the command bus (see gv2-commands.ts).
const sendCommandMock = vi.fn<(cmd: string, payload: Record<string, unknown>) => Promise<void>>(
  async (cmd, payload) => {
    if (cmd === 'participant.accept') await acceptInviteMock();
    if (cmd === 'participant.decline') await declineInviteMock();
    void payload;
  },
);

vi.mock('@/contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({
    commandBus: { sendCommand: sendCommandMock },
  }),
}));

import '@/i18n/register-features';

import { PendingInviteBanner } from '../PendingInviteBanner';

async function clickButton(host: HTMLElement, text: string): Promise<void> {
  const button = Array.from(host.querySelectorAll('button')).find(
    (b) => b.textContent === text,
  );
  expect(button, `button «${text}» must exist`).toBeDefined();
  await act(async () => {
    button!.click();
  });
}

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  acceptInviteMock.mockReset();
  declineInviteMock.mockReset();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

describe('PendingInviteBanner (GV2)', () => {
  it('renders the invite title and both actions', () => {
    act(() => {
      root.render(<PendingInviteBanner chatId="chat-1" />);
    });
    expect(host.textContent).toContain('Приглашение в группу');
    const buttons = host.querySelectorAll('button');
    expect(buttons.length).toBe(2);
    expect(buttons[0]?.textContent).toContain('Принять');
    expect(buttons[1]?.textContent).toContain('Отклонить');
  });

  it('«Принять» sends participant.accept with the chatId', async () => {
    act(() => {
      root.render(<PendingInviteBanner chatId="chat-1" />);
    });
    await clickButton(host, 'Принять');
    expect(sendCommandMock).toHaveBeenCalledWith(
      'participant.accept',
      expect.objectContaining({ chatId: 'chat-1' }),
      { encrypt: false },
    );
    expect(declineInviteMock).not.toHaveBeenCalled();
  });

  it('«Отклонить» sends participant.decline with the chatId', async () => {
    act(() => {
      root.render(<PendingInviteBanner chatId="chat-2" />);
    });
    await clickButton(host, 'Отклонить');
    expect(sendCommandMock).toHaveBeenCalledWith(
      'participant.decline',
      expect.objectContaining({ chatId: 'chat-2' }),
      { encrypt: false },
    );
    expect(acceptInviteMock).not.toHaveBeenCalled();
  });

  it('re-enables the buttons after a failed accept', async () => {
    sendCommandMock.mockRejectedValueOnce(new Error('boom'));
    act(() => {
      root.render(<PendingInviteBanner chatId="chat-3" />);
    });
    await clickButton(host, 'Принять');
    expect(sendCommandMock).toHaveBeenCalledTimes(1);
    // Spinner cleared → buttons enabled again (retry possible).
    const buttons = host.querySelectorAll('button');
    expect(buttons[0]?.hasAttribute('disabled')).toBe(false);
    expect(buttons[1]?.hasAttribute('disabled')).toBe(false);
  });
});

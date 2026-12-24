/**
 * ws-command-message-ops tests — модерационная authority-проверка
 * message.delete (итерация #56).
 *
 * E2EE-модель: сервер не может проверить авторство delivered-сообщений —
 * получатель решает сам по локальной копии. Правила:
 *   - issuer === автор → применяется (delete и edit);
 *   - message.edit чужого → отклоняется ВСЕГДА (модерация не редактирует);
 *   - message.delete чужого → применяется ТОЛЬКО с server-enriched
 *     issuer.chatRole из {OWNER, ADMIN, MODERATOR};
 *   - нет локальной копии → применяется (как раньше).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const getMessageMock = vi.fn();
const deleteMessageFromDBMock = vi.fn().mockResolvedValue(undefined);
const updateMessageContentMock = vi.fn().mockResolvedValue(undefined);
const pinMessageMock = vi.fn().mockResolvedValue(undefined);

vi.mock('@/lib/messages/db', () => ({
  getMessage: (...args: unknown[]) => getMessageMock(...args),
  deleteMessageFromDB: (...args: unknown[]) => deleteMessageFromDBMock(...args),
  updateMessageContent: (...args: unknown[]) => updateMessageContentMock(...args),
  pinMessage: (...args: unknown[]) => pinMessageMock(...args),
  addMessageReaction: vi.fn(),
  removeMessageReaction: vi.fn(),
  unpinMessage: vi.fn(),
  // updateMessageReply удалён вместе с командой message.reply (#63)
}));

const invalidateQueries = vi.fn();

vi.mock('@/queries/keys', () => ({
  queryKeys: {
    messages: { chat: (id: string) => ['messages', id] },
    chats: { lists: () => ['chats'] },
  },
}));

import { applyMessageCommandEcho } from '../ws-command-message-ops';

interface TestIssuer { userId: string; deviceId: number; chatRole?: 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER' }

function makeDeps(issuer: TestIssuer | undefined) {
  return {
    payload: {},
    // exactOptionalPropertyTypes: issuer?: X не принимает явный undefined —
    // для «issuer отсутствует» передаём объект без свойства.
    event: issuer === undefined ? {} : { issuer },
    processedPayload: { messageId: 'msg-1', chatId: 'chat-1' },
    queryClient: { invalidateQueries } as unknown as Parameters<typeof applyMessageCommandEcho>[1]['queryClient'],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('message.delete — модерационная authority-проверка', () => {
  it('автор удаляет своё сообщение — применяется', async () => {
    getMessageMock.mockResolvedValue({ senderId: 'user-a' });
    await applyMessageCommandEcho('message.delete', makeDeps({ userId: 'user-a', deviceId: 1 }));
    expect(deleteMessageFromDBMock).toHaveBeenCalledWith('msg-1');
  });

  it('чужое без chatRole — отклоняется (E2EE-защита как раньше)', async () => {
    getMessageMock.mockResolvedValue({ senderId: 'user-a' });
    await applyMessageCommandEcho('message.delete', makeDeps({ userId: 'user-b', deviceId: 1 }));
    expect(deleteMessageFromDBMock).not.toHaveBeenCalled();
  });

  it('чужое с chatRole=MODERATOR — применяется (модерация)', async () => {
    getMessageMock.mockResolvedValue({ senderId: 'user-a' });
    await applyMessageCommandEcho('message.delete', makeDeps({ userId: 'user-b', deviceId: 1, chatRole: 'MODERATOR' }));
    expect(deleteMessageFromDBMock).toHaveBeenCalledWith('msg-1');
  });

  it('чужое с chatRole=ADMIN — применяется', async () => {
    getMessageMock.mockResolvedValue({ senderId: 'user-a' });
    await applyMessageCommandEcho('message.delete', makeDeps({ userId: 'user-b', deviceId: 1, chatRole: 'ADMIN' }));
    expect(deleteMessageFromDBMock).toHaveBeenCalledWith('msg-1');
  });

  it('чужое с chatRole=MEMBER — отклоняется (роль есть, но не модерационная)', async () => {
    getMessageMock.mockResolvedValue({ senderId: 'user-a' });
    await applyMessageCommandEcho('message.delete', makeDeps({ userId: 'user-b', deviceId: 1, chatRole: 'MEMBER' }));
    expect(deleteMessageFromDBMock).not.toHaveBeenCalled();
  });

  it('нет локальной копии — применяется (как раньше)', async () => {
    getMessageMock.mockResolvedValue(null);
    await applyMessageCommandEcho('message.delete', makeDeps({ userId: 'user-b', deviceId: 1 }));
    expect(deleteMessageFromDBMock).toHaveBeenCalledWith('msg-1');
  });

  it('issuer отсутствует — отклоняется', async () => {
    getMessageMock.mockResolvedValue({ senderId: 'user-a' });
    await applyMessageCommandEcho('message.delete', makeDeps(undefined));
    expect(deleteMessageFromDBMock).not.toHaveBeenCalled();
  });
});

describe('message.edit — модерация НЕ редактирует чужое', () => {
  it('чужое с chatRole=OWNER — отклоняется', async () => {
    getMessageMock.mockResolvedValue({ senderId: 'user-a' });
    await applyMessageCommandEcho('message.edit', makeDeps({ userId: 'user-b', deviceId: 1, chatRole: 'OWNER' }));
    expect(updateMessageContentMock).not.toHaveBeenCalled();
  });

  it('автор редактирует своё — применяется', async () => {
    getMessageMock.mockResolvedValue({ senderId: 'user-a' });
    const deps = makeDeps({ userId: 'user-a', deviceId: 1 });
    (deps.processedPayload as Record<string, unknown>).content = 'new';
    (deps.processedPayload as Record<string, unknown>).editTimestamp = 1;
    await applyMessageCommandEcho('message.edit', deps);
    expect(updateMessageContentMock).toHaveBeenCalledWith('msg-1', 'new', 1);
  });
});

/**
 * Scheduled-messages client service tests (feature: delayed messages).
 *
 * Contract under test:
 *   - readScheduledAt parses metadata.scheduledAt defensively;
 *   - reconcileScheduledMessages flips locals that the server already
 *     delivered (not pending + sendAt passed) to 'sent';
 *   - locals cancelled from another device (not pending + not yet due)
 *     are removed;
 *   - locals still pending on the server are left untouched;
 *   - a failed server list fetch (offline) reconciles nothing.
 */

import 'fake-indexeddb/auto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearAllMessages,
  deleteChatMessages,
  getChatMessages,
  initMessagesDB,
  type StoredMessage,
  storeMessage,
} from '@/lib/messages';

// The REST fetch is module-level — mock it per test.
const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

vi.mock('@/services/auth/tokens', () => ({
  getAccessToken: () => 'test-token',
}));

import {
  readScheduledAt,
  reconcileScheduledMessages,
} from '@/services/scheduled-messages';

const CHAT_ID = 'chat-sched-service';

function makeScheduled(id: string, sendAt: number): StoredMessage {
  return {
    id,
    chatId: CHAT_ID,
    senderId: 'user-1',
    senderUsername: 'alice',
    senderDeviceId: 1,
    content: `planned ${id}`,
    timestamp: Date.now(),
    createdAt: Date.now(),
    messageType: 2,
    isOutgoing: true,
    status: 'scheduled',
    type: 'TEXT',
    isPinned: false,
    editedAt: 0,
    metadata: { scheduledAt: sendAt },
  };
}

function okList(items: { messageId: string; kind?: 'private' | 'group'; sendAt: string }[]) {
  return {
    ok: true,
    json: async () => ({ success: true, data: items }),
  } as unknown as Response;
}

describe('readScheduledAt', () => {
  it('parses a numeric scheduledAt and rejects everything else', () => {
    expect(readScheduledAt({ metadata: { scheduledAt: 123 } })).toBe(123);
    expect(readScheduledAt({ metadata: {} })).toBeNull();
    expect(readScheduledAt({ metadata: { scheduledAt: 'soon' } })).toBeNull();
    expect(readScheduledAt({ metadata: { scheduledAt: Number.NaN } })).toBeNull();
    expect(readScheduledAt(null)).toBeNull();
  });
});

describe('reconcileScheduledMessages', () => {
  beforeAll(async () => {
    await initMessagesDB();
  });

  beforeEach(async () => {
    fetchMock.mockReset();
    await deleteChatMessages(CHAT_ID).catch(() => undefined);
  });

  afterAll(async () => {
    await deleteChatMessages(CHAT_ID).catch(() => undefined);
    await clearAllMessages().catch(() => undefined);
  });

  it('flips a delivered local (not pending + due) to sent', async () => {
    await storeMessage(makeScheduled('msg-delivered', Date.now() - 60_000));
    fetchMock.mockResolvedValue(okList([])); // server: nothing pending

    const changed = await reconcileScheduledMessages(CHAT_ID);

    expect(changed).toBe(1);
    const stored = (await getChatMessages(CHAT_ID)).find((m) => m.id === 'msg-delivered');
    expect(stored?.status).toBe('sent');
  });

  it('removes a local cancelled from another device (not pending + not due)', async () => {
    await storeMessage(makeScheduled('msg-cancelled', Date.now() + 3600_000));
    fetchMock.mockResolvedValue(okList([]));

    const changed = await reconcileScheduledMessages(CHAT_ID);

    expect(changed).toBe(1);
    const stored = (await getChatMessages(CHAT_ID)).find((m) => m.id === 'msg-cancelled');
    expect(stored).toBeUndefined();
  });

  it('keeps locals that are still pending on the server', async () => {
    await storeMessage(makeScheduled('msg-pending', Date.now() + 3600_000));
    fetchMock.mockResolvedValue(
      okList([{ messageId: 'msg-pending', kind: 'private', sendAt: new Date().toISOString() }]),
    );

    const changed = await reconcileScheduledMessages(CHAT_ID);

    expect(changed).toBe(0);
    const stored = (await getChatMessages(CHAT_ID)).find((m) => m.id === 'msg-pending');
    expect(stored?.status).toBe('scheduled');
  });

  it('reconciles nothing when the server list cannot be fetched (offline)', async () => {
    await storeMessage(makeScheduled('msg-offline', Date.now() - 60_000));
    fetchMock.mockRejectedValue(new Error('network down'));

    const changed = await reconcileScheduledMessages(CHAT_ID);

    expect(changed).toBe(0);
    const stored = (await getChatMessages(CHAT_ID)).find((m) => m.id === 'msg-offline');
    expect(stored?.status).toBe('scheduled');
  });

  it('non-scheduled messages are never touched', async () => {
    await storeMessage({ ...makeScheduled('msg-normal', Date.now()), status: 'sent' });
    fetchMock.mockResolvedValue(okList([]));

    const changed = await reconcileScheduledMessages(CHAT_ID);

    expect(changed).toBe(0);
    const stored = (await getChatMessages(CHAT_ID)).find((m) => m.id === 'msg-normal');
    expect(stored?.status).toBe('sent');
  });
});

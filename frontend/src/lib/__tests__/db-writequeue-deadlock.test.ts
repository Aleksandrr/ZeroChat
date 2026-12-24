/**
 * Regression test: write-queue deadlock in message UPDATE flows.
 *
 * Bug (found during live re-verification, 2026-09-03):
 * `pinMessage` / `unpinMessage` / `updateMessageContent` /
 * `updateMessageReply` / `updateMessageStatus` each wrapped their body in
 * `withWriteQueue`, and internally called `overwriteMessage` — which ALSO
 * acquired the same `withWriteQueue`. The inner acquisition waited on a
 * queue promise that could only be released by the outer operation
 * completing, which itself waited on the inner one: a classic
 * self-deadlock. Every pin/edit/reply/status command therefore timed out
 * after the 5 s `withTimeout`, the command_event handler aborted BEFORE
 * the query invalidation, and the UI went stale even though the write
 * landed LATE (after the outer `finally` released the queue).
 *
 * Fix: queued wrappers call the queue-free `putMessageDirect`; only
 * external callers go through the queued public `overwriteMessage`.
 *
 * These tests would deadlock (5 s + rejected promise) on the old code.
 */

import 'fake-indexeddb/auto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  clearAllMessages,
  getMessage,
  initMessagesDB,
  pinMessage,
  type StoredMessage,
  storeMessage,
  unpinMessage,
  updateMessageContent,
} from '@/lib/messages/db';

const makeMessage = (id: string): StoredMessage =>
  ({
    id,
    chatId: 'chat-deadlock-test',
    senderId: 'user-a',
    senderName: 'A',
    content: 'message ' + id,
    type: 'TEXT' as const,
    createdAt: Date.now(),
    timestamp: Date.now(),
    status: 'DELIVERED' as const,
    isPinned: false,
    isEdited: false,
    reactions: [],
    attachments: [],
  }) as unknown as StoredMessage;

/** The old deadlock made each of these take ≥ 5000 ms and REJECT. */
const DEADLOCK_TIMEOUT_MS = 5000;
const FAST_BUDGET_MS = 2500;

describe('write-queue deadlock regression (pin/unpin/edit)', () => {
  beforeAll(async () => {
    await initMessagesDB();
  });

  beforeEach(async () => {
    await clearAllMessages();
    await storeMessage(makeMessage('msg-deadlock-1'));
  });

  afterAll(async () => {
    await clearAllMessages();
  });

  it('pinMessage completes quickly (no nested queue acquisition)', async () => {
    const t0 = Date.now();
    await pinMessage('msg-deadlock-1', 12345);
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(DEADLOCK_TIMEOUT_MS);
    expect(elapsed).toBeLessThan(FAST_BUDGET_MS);

    const stored = await getMessage('msg-deadlock-1');
    expect(stored?.isPinned).toBe(true);
    expect((stored?.metadata as Record<string, unknown> | undefined)?.pinnedAt).toBe(12345);
  });

  it('unpinMessage completes quickly after pin', async () => {
    await pinMessage('msg-deadlock-1', 1);

    const t0 = Date.now();
    await unpinMessage('msg-deadlock-1');
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(FAST_BUDGET_MS);
    const stored = await getMessage('msg-deadlock-1');
    expect(stored?.isPinned).toBe(false);
  });

  it('updateMessageContent completes quickly and persists the edit', async () => {
    const t0 = Date.now();
    await updateMessageContent('msg-deadlock-1', 'edited content', 42);
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(FAST_BUDGET_MS);

    const stored = await getMessage('msg-deadlock-1');
    expect(stored?.content).toBe('edited content');
    expect(stored?.isEdited).toBe(true);
    expect(stored?.editedAt).toBe(42);
  });

  it('bursts of queued updates do not serialize into per-op timeouts', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const m = makeMessage('msg-burst-' + i);
      ids.push(m.id);
      await storeMessage(m);
    }

    const t0 = Date.now();
    await Promise.all(ids.map((id, i) => pinMessage(id, i)));
    const elapsed = Date.now() - t0;

    // Old code: first op deadlocks 5 s, every other queued op inherits the
    // delay chain. New code: 8 queued writes complete in well under 5 s.
    expect(elapsed).toBeLessThan(DEADLOCK_TIMEOUT_MS);
    for (const id of ids) {
      const stored = await getMessage(id);
      expect(stored?.isPinned).toBe(true);
    }
  });
});

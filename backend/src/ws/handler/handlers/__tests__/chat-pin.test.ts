import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { WebSocketManager } from '../../../manager.js';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env). Same pattern as
// chat-archive.test.ts, pointed at the shared test database.
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../../../prisma/client.js');
const { executeCommand } = await import('../command-handlers.js');

/**
 * chat.pin / chat.unpin — per-user pin persistence
 * (chat_users."isPinned", migration 20260924000000, directive 2026-09-24).
 *
 * Contract:
 *   - The flag lives on the PINNER's membership row — pinning is the
 *     user's private list-ordering state and must never leak to other
 *     participants (same trust model as chat.archive).
 *   - getUserChats exposes isPinned per requesting user, so the pin
 *     survives reload and reaches every device of the pinner.
 */
describe('chat.pin / chat.unpin (command handlers)', () => {
  let aliceId: string;
  let bobId: string;
  let chatId: string;
  // Per-user commands never touch the manager — a stub is enough.
  const managerStub = {} as WebSocketManager;

  beforeAll(async () => {
    const ts = Date.now();
    const alice = await prisma.user.create({
      data: { username: `pin_alice_${ts}`, displayName: 'Alice', password: 'x' },
    });
    const bob = await prisma.user.create({
      data: { username: `pin_bob_${ts}`, displayName: 'Bob', password: 'x' },
    });
    aliceId = alice.id;
    bobId = bob.id;

    const chat = await prisma.chat.create({
      data: {
        type: 'PRIVATE',
        createdById: aliceId,
        chatUsers: {
          create: [
            { userId: aliceId, role: 'OWNER' },
            { userId: bobId, role: 'MEMBER' },
          ],
        },
      },
    });
    chatId = chat.id;
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { username: { startsWith: 'pin_' } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    if (ids.length > 0) {
      const chats = await prisma.chat.findMany({
        where: { chatUsers: { some: { userId: { in: ids } } } },
        select: { id: true },
      });
      const chatIds = chats.map((c) => c.id);
      if (chatIds.length > 0) {
        await prisma.message.deleteMany({ where: { chatId: { in: chatIds } } });
        await prisma.chatUser.deleteMany({ where: { chatId: { in: chatIds } } });
        await prisma.chat.deleteMany({ where: { id: { in: chatIds } } });
      }
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
  });

  it('pins the issuer and only the issuer', async () => {
    const result = await executeCommand('chat.pin', { chatId }, aliceId, managerStub);
    expect(result).toEqual({ pinned: true });

    const aliceRow = await prisma.chatUser.findUniqueOrThrow({
      where: { chatId_userId: { chatId, userId: aliceId } },
    });
    expect(aliceRow.isPinned).toBe(true);

    // Per-user isolation: Bob's membership row is untouched.
    const bobRow = await prisma.chatUser.findUniqueOrThrow({
      where: { chatId_userId: { chatId, userId: bobId } },
    });
    expect(bobRow.isPinned).toBe(false);
  });

  it('unpin clears the flag (idempotent)', async () => {
    await executeCommand('chat.pin', { chatId }, aliceId, managerStub);
    const result = await executeCommand('chat.unpin', { chatId }, aliceId, managerStub);
    expect(result).toEqual({ unpinned: true });

    const row = await prisma.chatUser.findUniqueOrThrow({
      where: { chatId_userId: { chatId, userId: aliceId } },
    });
    expect(row.isPinned).toBe(false);

    // Repeating unpin on an already-unpinned chat is a no-op.
    const again = await executeCommand('chat.unpin', { chatId }, aliceId, managerStub);
    expect(again).toEqual({ unpinned: true });
  });

  it('rejects pin from a non-participant', async () => {
    const outsider = await prisma.user.create({
      data: { username: `pin_outsider_${Date.now()}`, displayName: 'Outsider', password: 'x' },
    });
    try {
      await expect(
        executeCommand('chat.pin', { chatId }, outsider.id, managerStub),
      ).rejects.toThrow('Вы не являетесь участником этого чата');
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
    }
  });

  it('getUserChats exposes isPinned per user (survives reload)', async () => {
    const { getUserChats } = await import('../../../../services/chats.js');

    await executeCommand('chat.pin', { chatId }, aliceId, managerStub);

    // Alice sees the chat pinned…
    const aliceChats = await getUserChats(aliceId);
    const aliceView = aliceChats.find((c) => c.id === chatId);
    expect(aliceView?.isPinned).toBe(true);

    // …while Bob's view of the SAME chat is not pinned (no leak).
    const bobChats = await getUserChats(bobId);
    const bobView = bobChats.find((c) => c.id === chatId);
    expect(bobView?.isPinned).toBe(false);

    // cleanup
    await executeCommand('chat.unpin', { chatId }, aliceId, managerStub);
    const after = await getUserChats(aliceId);
    expect(after.find((c) => c.id === chatId)?.isPinned).toBe(false);
  });
});

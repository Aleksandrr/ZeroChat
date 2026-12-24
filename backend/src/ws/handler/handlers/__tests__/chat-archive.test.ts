import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { WebSocketManager } from '../../../manager.js';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env). Same pattern as
// chat-mute.test.ts, pointed at the shared test database.
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../../../prisma/client.js');
const { executeCommand } = await import('../command-handlers.js');

/**
 * chat.archive / chat.unarchive — per-user archive persistence
 * (chat_users."isArchived", migration 20260923000000).
 *
 * Contract (directive 2026-09-23 «делай архивы»):
 *   - The flag lives on the ARCHIVER's membership row — archiving is the
 *     user's private view state and must never leak to other participants.
 *   - getUserChats exposes isArchived per requesting user, so the state
 *     survives reload (previously it was optimistic-only and evaporated
 *     on F5).
 */
describe('chat.archive / chat.unarchive (command handlers)', () => {
  let aliceId: string;
  let bobId: string;
  let chatId: string;
  // Per-user commands never touch the manager — a stub is enough.
  const managerStub = {} as WebSocketManager;

  beforeAll(async () => {
    const ts = Date.now();
    const alice = await prisma.user.create({
      data: { username: `arch_alice_${ts}`, displayName: 'Alice', password: 'x' },
    });
    const bob = await prisma.user.create({
      data: { username: `arch_bob_${ts}`, displayName: 'Bob', password: 'x' },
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
      where: { username: { startsWith: 'arch_' } },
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

  it('archives the issuer and only the issuer', async () => {
    const result = await executeCommand('chat.archive', { chatId }, aliceId, managerStub);
    expect(result).toEqual({ archived: true });

    const aliceRow = await prisma.chatUser.findUniqueOrThrow({
      where: { chatId_userId: { chatId, userId: aliceId } },
    });
    expect(aliceRow.isArchived).toBe(true);

    // Per-user isolation: Bob's membership row is untouched.
    const bobRow = await prisma.chatUser.findUniqueOrThrow({
      where: { chatId_userId: { chatId, userId: bobId } },
    });
    expect(bobRow.isArchived).toBe(false);
  });

  it('unarchive clears the flag (idempotent)', async () => {
    await executeCommand('chat.archive', { chatId }, aliceId, managerStub);
    const result = await executeCommand('chat.unarchive', { chatId }, aliceId, managerStub);
    expect(result).toEqual({ unarchived: true });

    const row = await prisma.chatUser.findUniqueOrThrow({
      where: { chatId_userId: { chatId, userId: aliceId } },
    });
    expect(row.isArchived).toBe(false);

    // Repeating unarchive on an already-unarchived chat is a no-op.
    const again = await executeCommand('chat.unarchive', { chatId }, aliceId, managerStub);
    expect(again).toEqual({ unarchived: true });
  });

  it('rejects archive from a non-participant', async () => {
    const outsider = await prisma.user.create({
      data: { username: `arch_outsider_${Date.now()}`, displayName: 'Outsider', password: 'x' },
    });
    try {
      await expect(
        executeCommand('chat.archive', { chatId }, outsider.id, managerStub),
      ).rejects.toThrow('Вы не являетесь участником этого чата');
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
    }
  });

  it('getUserChats exposes isArchived per user (survives reload)', async () => {
    const { getUserChats } = await import('../../../../services/chats.js');

    await executeCommand('chat.archive', { chatId }, aliceId, managerStub);

    // Alice sees the chat archived…
    const aliceChats = await getUserChats(aliceId);
    const aliceView = aliceChats.find((c) => c.id === chatId);
    expect(aliceView?.isArchived).toBe(true);

    // …while Bob's view of the SAME chat is not archived (no leak).
    const bobChats = await getUserChats(bobId);
    const bobView = bobChats.find((c) => c.id === chatId);
    expect(bobView?.isArchived).toBe(false);

    // cleanup
    await executeCommand('chat.unarchive', { chatId }, aliceId, managerStub);
    const after = await getUserChats(aliceId);
    expect(after.find((c) => c.id === chatId)?.isArchived).toBe(false);
  });
});

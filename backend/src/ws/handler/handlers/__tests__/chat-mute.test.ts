import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { WebSocketManager } from '../../../manager.js';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env). Same pattern as
// api.integration.test.ts, pointed at the shared test database.
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../../../prisma/client.js');
const { executeCommand } = await import('../command-handlers.js');

/**
 * chat.mute / chat.unmute — per-user mute persistence (chat_user_mutes).
 *
 * Contract (final design, migration 20260910120000_add_chat_user_mute):
 *   - mutedUntil = ISO string  → muted until that timestamp
 *   - mutedUntil = null        → muted forever
 *   - Mute is PRIVATE: one row per (user, chat), never broadcast, and
 *     must not leak to the other participant's chat row state.
 *   - getUserChats lazily treats an expired mutedUntil as unmuted
 *     (expired rows are cleaned up on chat-list reads).
 */

describe('chat.mute / chat.unmute (command handlers)', () => {
  let aliceId: string;
  let bobId: string;
  let chatId: string;
  // chat.mute path never touches the manager — a stub is enough.
  const managerStub = {} as WebSocketManager;

  beforeAll(async () => {
    const ts = Date.now();
    const alice = await prisma.user.create({
      data: { username: `mute_alice_${ts}`, displayName: 'Alice', password: 'x' },
    });
    const bob = await prisma.user.create({
      data: { username: `mute_bob_${ts}`, displayName: 'Bob', password: 'x' },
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
    // FK order: chatUserMutes -> messages -> chatUsers -> chats -> users
    const users = await prisma.user.findMany({
      where: { username: { startsWith: 'mute_' } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    if (ids.length > 0) {
      await prisma.chatUserMute.deleteMany({ where: { userId: { in: ids } } });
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

  it('mutes forever when mutedUntil is null', async () => {
    const result = await executeCommand('chat.mute', { chatId, mutedUntil: null }, aliceId, managerStub);
    expect(result).toEqual({ muted: true, mutedUntil: null });

    const row = await prisma.chatUserMute.findUniqueOrThrow({
      where: { userId_chatId: { userId: aliceId, chatId } },
    });
    expect(row.mutedUntil).toBeNull();
  });

  it('mutes until a timestamp and echoes it back', async () => {
    const until = new Date(Date.now() + 3600_000).toISOString();
    const result = await executeCommand('chat.mute', { chatId, mutedUntil: until }, aliceId, managerStub);
    expect(result).toEqual({ muted: true, mutedUntil: until });

    const row = await prisma.chatUserMute.findUniqueOrThrow({
      where: { userId_chatId: { userId: aliceId, chatId } },
    });
    expect(row.mutedUntil?.toISOString()).toBe(until);
  });

  it('mute is per-user: Bob stays unmuted while Alice is muted', async () => {
    await executeCommand('chat.mute', { chatId, mutedUntil: null }, aliceId, managerStub);

    const bobRow = await prisma.chatUserMute.findUnique({
      where: { userId_chatId: { userId: bobId, chatId } },
    });
    expect(bobRow).toBeNull();
  });

  it('unmute clears the row (idempotent)', async () => {
    await executeCommand('chat.mute', { chatId, mutedUntil: null }, aliceId, managerStub);
    const result = await executeCommand('chat.unmute', { chatId }, aliceId, managerStub);
    expect(result).toEqual({ unmuted: true });

    const row = await prisma.chatUserMute.findUnique({
      where: { userId_chatId: { userId: aliceId, chatId } },
    });
    expect(row).toBeNull();

    // Repeating unmute is a no-op, not an error.
    const again = await executeCommand('chat.unmute', { chatId }, aliceId, managerStub);
    expect(again).toEqual({ unmuted: true });
  });

  it('rejects mute from a non-participant', async () => {
    const outsider = await prisma.user.create({
      data: { username: `mute_outsider_${Date.now()}`, displayName: 'Outsider', password: 'x' },
    });
    try {
      await expect(
        executeCommand('chat.mute', { chatId, mutedUntil: null }, outsider.id, managerStub),
      ).rejects.toThrow('Not a participant of this chat');
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
    }
  });

  it('rejects an unparseable mutedUntil datetime', async () => {
    await expect(
      executeCommand('chat.mute', { chatId, mutedUntil: 'not-a-date' }, aliceId, managerStub),
    ).rejects.toThrow('Invalid mutedUntil datetime');
  });

  it('getUserChats returns per-user effective mute with lazy expiry', async () => {
    // Import lazily so the prisma singleton points at the same DB.
    const { getUserChats } = await import('../../../../services/chats.js');

    // 1. Muted forever → isMuted true, mutedUntil null
    await executeCommand('chat.mute', { chatId, mutedUntil: null }, aliceId, managerStub);
    let chats = await getUserChats(aliceId);
    let mine = chats.find((c) => c.id === chatId);
    expect(mine?.isMuted).toBe(true);
    expect(mine?.mutedUntil).toBeNull();

    // Bob sees the same chat unmuted (per-user isolation at API level)
    const bobChats = await getUserChats(bobId);
    const bobView = bobChats.find((c) => c.id === chatId);
    expect(bobView?.isMuted).toBe(false);

    // 2. Expired mutedUntil → lazily unmuted (row cleaned up on read)
    const past = new Date(Date.now() - 1000).toISOString();
    await executeCommand('chat.mute', { chatId, mutedUntil: past }, aliceId, managerStub);
    chats = await getUserChats(aliceId);
    mine = chats.find((c) => c.id === chatId);
    expect(mine?.isMuted).toBe(false);
    expect(mine?.mutedUntil).toBeNull();
    const expiredRow = await prisma.chatUserMute.findUnique({
      where: { userId_chatId: { userId: aliceId, chatId } },
    });
    expect(expiredRow).toBeNull();

    // 3. Future mutedUntil → isMuted true + ISO echo
    const future = new Date(Date.now() + 7200_000).toISOString();
    await executeCommand('chat.mute', { chatId, mutedUntil: future }, aliceId, managerStub);
    chats = await getUserChats(aliceId);
    mine = chats.find((c) => c.id === chatId);
    expect(mine?.isMuted).toBe(true);
    expect(mine?.mutedUntil).toBe(future);

    // cleanup
    await executeCommand('chat.unmute', { chatId }, aliceId, managerStub);
  });
});

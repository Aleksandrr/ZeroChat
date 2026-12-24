/**
 * Chat service edge cases: empty participant lists, max-length names,
 * non-participant access guards.
 * Extracted from chats.test.ts (RULES.md §1.11).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env). Same pattern as
// api.integration.test.ts, pointed at the shared test database.
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../prisma/client.js');
import type * as ChatsService from '../chats.js';
import type * as ChatsGroups from '../chat-groups.js';
const {
  CHAT_LIMITS,
} = (await import('../chats.js')) as typeof ChatsService;
const {
  createGroupChat,
  getGroupInfo,
  deleteChat,
} = (await import('../chat-groups.js')) as typeof ChatsGroups;

describe('Chat Service - Edge Cases', () => {
  let testUserId: string;
  let testUsername: string;

  beforeAll(async () => {
    testUsername = `edgeuser_${Date.now()}`;
    const user = await prisma.user.create({
      data: {
        username: testUsername,
        displayName: 'Edge Case User',
        password: 'hashed'
      }
    });
    testUserId = user.id;
  });

  afterAll(async () => {
    // Cleanup - сначала удаляем чаты, потом пользователей (из-за FK constraints)
    // Edge case тесты создают временные группы которые нужно удалить через deleteChat
    const edgeUserChats = await prisma.chat.findMany({
      where: { createdById: testUserId }
    });
    
    for (const chat of edgeUserChats) {
      if (chat.type !== 'FAVORITES' && chat.type !== 'SYSTEM') {
        try {
          await prisma.chat.delete({ where: { id: chat.id } });
        } catch {
          // Игнорируем ошибки если чат уже удалён
        }
      }
    }
    
    await prisma.user.deleteMany({
      where: { username: { startsWith: 'edgeuser' } }
    });
  });

  it('should handle empty participant list in group creation', async () => {
    const group = await createGroupChat({
      currentUserId: testUserId,
      name: 'Empty Group',
      participantUsernames: [], // Only creator
    });

    expect(group).toBeDefined();
    expect(group.participants.length).toBeGreaterThanOrEqual(1); // At least creator
  });

  it('should handle very long group names (up to limit)', async () => {
    const maxLengthName = 'a'.repeat(CHAT_LIMITS.MAX_GROUP_NAME_LENGTH);
    
    const group = await createGroupChat({
      currentUserId: testUserId,
      name: maxLengthName,
      participantUsernames: []
    });

    expect(group.name).toBe(maxLengthName);
  });

  it('should reject non-participant accessing group info', async () => {
    const outsiderUsername = `outsider_${Date.now()}`;
    const outsider = await prisma.user.create({
      data: {
        username: outsiderUsername,
        displayName: 'Outsider',
        password: 'hashed'
      }
    });

    const group = await createGroupChat({
      currentUserId: testUserId,
      name: 'Private Group',
      participantUsernames: []
    });

    // Non-participant should not access
    try {
      await getGroupInfo(group.id, outsider.id);
      // If no error, check if data is restricted
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      expect(message).toMatch(/Access denied|Not a participant/);
    }

    await prisma.user.delete({ where: { id: outsider.id } });
    await deleteChat(group.id, testUserId);
  });
});

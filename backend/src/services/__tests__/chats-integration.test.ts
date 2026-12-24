/**
 * Chat service integration flows: full group lifecycle and the
 * private-chat flow against the shared test database.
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
  createPrivateChat,
  findExistingPrivateChat,
  getUserRole,
} = (await import('../chats.js')) as typeof ChatsService;
const {
  createGroupChat,
  getGroupInfo,
  leaveGroup,
  deleteChat,
} = (await import('../chat-groups.js')) as typeof ChatsGroups;

describe('Chat Service - Integration Tests', () => {
  let userId1: string;
  let userId2: string;
  let username1: string;
  let username2: string;
  let groupChatId: string;

  beforeAll(async () => {
    // Setup users
    username1 = `intuser1_${Date.now()}`;
    username2 = `intuser2_${Date.now()}`;

    const u1 = await prisma.user.create({
      data: {
        username: username1,
        displayName: 'Integration User 1',
        password: 'hashed'
      }
    });
    userId1 = u1.id;

    const u2 = await prisma.user.create({
      data: {
        username: username2,
        displayName: 'Integration User 2',
        password: 'hashed'
      }
    });
    userId2 = u2.id;
  });

  afterAll(async () => {
    // Cleanup - сначала удаляем чаты ВСЕХ intuser-пользователей (включая
    // осиротевшие записи от прерванных прогонов — иначе user.deleteMany
    // падает по FK chats_createdById_fkey и оставляет новые сироты),
    // потом пользователей.
    const intUsers = await prisma.user.findMany({
      where: { username: { startsWith: 'intuser' } },
      select: { id: true },
    });
    await prisma.chat.deleteMany({
      where: { createdById: { in: intUsers.map(u => u.id) } },
    });

    await prisma.user.deleteMany({
      where: { username: { startsWith: 'intuser' } },
    });
  });

  it('should complete full group chat lifecycle', async () => {
    // 1. Create group
    const group = await createGroupChat({
      currentUserId: userId1,
      name: 'Lifecycle Test Group',
      participantUsernames: []
      // description field removed from schema
    });
    groupChatId = group.id;

    // 2. Verify creation
    const groupInfo = await getGroupInfo(groupChatId, userId1);
    expect(groupInfo.name).toBe('Lifecycle Test Group');
    expect(groupInfo.participants.length).toBe(1);

    // 3. Add first participant (using username)
    const username2_local = `intuser2_lifecycle_${Date.now()}`;
    const user2_lifecycle = await prisma.user.create({
      data: {
        username: username2_local,
        displayName: 'Lifecycle User 2',
        password: 'hashed'
      }
    });

    await prisma.chatUser.create({ data: { chatId: groupChatId, userId: user2_lifecycle.id, role: 'MEMBER' } });
    
    let updatedInfo = await getGroupInfo(groupChatId, userId1);
    expect(updatedInfo.participants.length).toBe(2);

    // 4. Add another participant (using username)
    const username3 = `intuser3_${Date.now()}`;
    const user3 = await prisma.user.create({
      data: {
        username: username3,
        displayName: 'Integration User 3',
        password: 'hashed'
      }
    });

    await prisma.chatUser.create({ data: { chatId: groupChatId, userId: user3.id, role: 'MEMBER' } });
    
    updatedInfo = await getGroupInfo(groupChatId, userId1);
    expect(updatedInfo.participants.length).toBe(3);

    // 5. Promote to admin
    await prisma.chatUser.update({ where: { chatId_userId: { chatId: groupChatId, userId: user2_lifecycle.id } }, data: { role: 'ADMIN' } });
    const role = await getUserRole(groupChatId, user2_lifecycle.id);
    expect(role).toBe('ADMIN');

    // 6. Demote back
    await prisma.chatUser.update({ where: { chatId_userId: { chatId: groupChatId, userId: user2_lifecycle.id } }, data: { role: 'MEMBER' } });

    // 7. User leaves
    await leaveGroup(groupChatId, user3.id);
    const finalInfo = await getGroupInfo(groupChatId, userId1);
    expect(finalInfo.participants.length).toBe(2);

    // 8. Cleanup
    await prisma.user.delete({ where: { id: user3.id } });
    await prisma.user.delete({ where: { id: user2_lifecycle.id } });
    await deleteChat(groupChatId, userId1);
  });

  it('should handle private chat flow', async () => {
    // 1. Create private chat
    const chat1 = await createPrivateChat({
      currentUserId: userId1,
      contactUsername: username2
    });

    // 2. Find existing
    const chat2 = await findExistingPrivateChat(userId1, userId2);
    expect(chat2?.id).toBe(chat1.chat.id);

    // 3. Both users should see it in their chats
    const user1Chats = await prisma.chatUser.findMany({
      where: { userId: userId1 }
    });
    expect(user1Chats.some(cu => cu.chatId === chat1.chat.id)).toBe(true);

    const user2Chats = await prisma.chatUser.findMany({
      where: { userId: userId2 }
    });
    expect(user2Chats.some(cu => cu.chatId === chat1.chat.id)).toBe(true);
  });
});

/**
 * Moderation permission tests (итерация #56): MODERATOR rights —
 * deletion of others' messages (flat Telegram-like model with OWNER
 * protection) and participant removal (MEMBER-only ladder).
 *
 * Real-DB integration (same pattern as services/__tests__/chats.test.ts):
 * canDeleteMessage reads pending message rows and chatUser roles.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env).
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../../prisma/client.js');
import type * as Permissions from '../permissions.js';
const { canDeleteMessage, canRemoveParticipant } =
  (await import('../permissions.js')) as typeof Permissions;

describe('Moderation permissions (iteration #56)', () => {
  let ownerId: string;
  let adminId: string;
  let moderatorId: string;
  let memberId: string;
  let outsiderId: string;
  let groupId: string;
  let otherGroupId: string; // для IDOR-кейса

  // Pending-сообщения (offline-очередь): metadata.pendingDeviceId — именно
  // такие строки трогает серверный DELETE в deleteMessage.
  const pendingMessageIds: string[] = [];

  async function createPendingMessage(chatId: string, authorId: string): Promise<string> {
    const id = crypto.randomUUID();
    await prisma.message.create({
      data: {
        id,
        chatId,
        authorId,
        content: 'pending-' + id.slice(0, 8),
        type: 'TEXT',
        metadata: { pendingDeviceId: 'dev-test' },
      },
    });
    pendingMessageIds.push(id);
    return id;
  }

  beforeAll(async () => {
    const stamp = Date.now();
    const mkUser = async (n: string) => {
      const u = await prisma.user.create({
        data: { username: `mod${n}_${stamp}`, displayName: `Mod ${n}`, password: 'x' },
      });
      return u.id;
    };
    ownerId = await mkUser('owner');
    adminId = await mkUser('admin');
    moderatorId = await mkUser('moderator');
    memberId = await mkUser('member');
    outsiderId = await mkUser('outsider');

    const mkGroup = async (name: string) => {
      const g = await prisma.chat.create({
        data: {
          name,
          type: 'GROUP',
          isGroup: true,
          createdById: ownerId,
        },
      });
      return g.id;
    };
    groupId = await mkGroup('mod-test-group');
    otherGroupId = await mkGroup('mod-test-other');

    const mkMember = (chatId: string, userId: string, role: 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER') =>
      prisma.chatUser.create({
        data: { id: crypto.randomUUID(), chatId, userId, role },
      });

    // Основная группа: полный набор ролей.
    await mkMember(groupId, ownerId, 'OWNER');
    await mkMember(groupId, adminId, 'ADMIN');
    await mkMember(groupId, moderatorId, 'MODERATOR');
    await mkMember(groupId, memberId, 'MEMBER');

    // Вторая группа: участник-аутсайдер (для IDOR-кейса).
    await mkMember(otherGroupId, outsiderId, 'MEMBER');
  });

  afterAll(async () => {
    // Cleanup в FK-порядке: messages -> chatUsers -> chats -> users.
    const ids = [ownerId, adminId, moderatorId, memberId, outsiderId];
    if (pendingMessageIds.length > 0) {
      await prisma.message.deleteMany({ where: { id: { in: pendingMessageIds } } });
    }
    await prisma.chatUser.deleteMany({ where: { userId: { in: ids } } });
    await prisma.chat.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  });

  describe('canDeleteMessage — модерация чужих pending-сообщений', () => {
    it('участник удаляет СВОЁ pending-сообщение для всех', async () => {
      const msgId = await createPendingMessage(groupId, memberId);
      expect(
        await canDeleteMessage(memberId, msgId, groupId, true),
      ).toBe(true);
    });

    it('MEMBER НЕ может удалить чужое pending-сообщение', async () => {
      const msgId = await createPendingMessage(groupId, ownerId);
      expect(
        await canDeleteMessage(memberId, msgId, groupId, true),
      ).toBe(false);
    });

    it('MODERATOR может удалить чужое (MEMBER) pending-сообщение', async () => {
      const msgId = await createPendingMessage(groupId, memberId);
      expect(
        await canDeleteMessage(moderatorId, msgId, groupId, true),
      ).toBe(true);
    });

    it('MODERATOR НЕ может удалить сообщение OWNER (неприкосновенен)', async () => {
      const msgId = await createPendingMessage(groupId, ownerId);
      expect(
        await canDeleteMessage(moderatorId, msgId, groupId, true),
      ).toBe(false);
    });

    it('ADMIN может удалить сообщение MODERATOR (плоская модель)', async () => {
      const msgId = await createPendingMessage(groupId, moderatorId);
      expect(
        await canDeleteMessage(adminId, msgId, groupId, true),
      ).toBe(true);
    });

    it('OWNER может удалить любое чужое pending-сообщение', async () => {
      const msgId = await createPendingMessage(groupId, adminId);
      expect(
        await canDeleteMessage(ownerId, msgId, groupId, true),
      ).toBe(true);
    });

    it('delivered-сообщение (нет строки): участник проходит — решают получатели', async () => {
      expect(
        await canDeleteMessage(memberId, crypto.randomUUID(), groupId, true),
      ).toBe(true);
    });

    it('IDOR: строка из ДРУГОГО чата отклоняется, даже с ролью модератора', async () => {
      const foreignMsgId = await createPendingMessage(otherGroupId, outsiderId);
      expect(
        await canDeleteMessage(moderatorId, foreignMsgId, groupId, true),
      ).toBe(false);
    });

    it('deleteForMe доступен любому участнику', async () => {
      const msgId = await createPendingMessage(groupId, ownerId);
      expect(
        await canDeleteMessage(memberId, msgId, groupId, false),
      ).toBe(true);
    });

    it('не-участник не проходит даже deleteForMe', async () => {
      expect(
        await canDeleteMessage(outsiderId, crypto.randomUUID(), groupId, false),
      ).toBe(false);
    });
  });

  describe('canRemoveParticipant — MODERATOR получил право кика', () => {
    it('MODERATOR исключает MEMBER', async () => {
      expect(
        await canRemoveParticipant(moderatorId, groupId, memberId),
      ).toBe(true);
    });

    it('MODERATOR НЕ исключает MODERATOR/ADMIN/OWNER', async () => {
      expect(
        await canRemoveParticipant(moderatorId, groupId, moderatorId),
      ).toBe(false);
      expect(
        await canRemoveParticipant(moderatorId, groupId, adminId),
      ).toBe(false);
      expect(
        await canRemoveParticipant(moderatorId, groupId, ownerId),
      ).toBe(false);
    });

    it('MEMBER по-прежнему никого не исключает', async () => {
      expect(
        await canRemoveParticipant(memberId, groupId, moderatorId),
      ).toBe(false);
    });

    it('OWNER исключает MODERATOR (как и раньше — всех кроме OWNER)', async () => {
      expect(
        await canRemoveParticipant(ownerId, groupId, moderatorId),
      ).toBe(true);
    });
  });
});

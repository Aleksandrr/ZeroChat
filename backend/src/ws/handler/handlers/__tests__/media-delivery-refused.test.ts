import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { WebSocketManager } from '../../../manager.js';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env). Same pattern as
// chat-mute.test.ts, pointed at the shared test database.
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../../../prisma/client.js');
const { executeCommand } = await import('../command-handlers.js');
const { checkPermission } = await import('../../permissions.js');
const { getAffectedUsers } = await import('../command-helpers.js');
const { commandSchemas } = await import('../command-schemas.js');

/**
 * media.delivery_refused — уведомление автора вложения о том, что
 * устройство получателя не смогло принять вложение (квота хранилища
 * девайса заполнена; директива владельца 2026-09-19: сервер = транзит,
 * квоты хранения/загрузки — только на девайсах).
 *
 * Контракт:
 *   - имплементация: участник чата отправляет отказ → { notified: true };
 *     не-участник получает отказ сервера;
 *   - маршрутизация: событие адресовано ТОЛЬКО payload.userId (автору
 *     вложения) + issuer (свои другие устройства), НЕ всему чату;
 *   - разрешения: участник чата — да, посторонний — нет;
 *   - wire-схема: reason строго 'storage_full', размеры положительные.
 */

describe('media.delivery_refused (command bus)', () => {
  let senderId: string;    // автор вложения (адресат уведомления)
  let receiverId: string;  // отправитель отказа (получатель вложения)
  let bystanderId: string; // третий участник группового чата
  let chatId: string;
  const managerStub = {} as WebSocketManager;

  beforeAll(async () => {
    const ts = Date.now();
    const sender = await prisma.user.create({
      data: { username: `mdr_sender_${ts}`, displayName: 'Sender', password: 'x' },
    });
    const receiver = await prisma.user.create({
      data: { username: `mdr_receiver_${ts}`, displayName: 'Receiver', password: 'x' },
    });
    const bystander = await prisma.user.create({
      data: { username: `mdr_bystander_${ts}`, displayName: 'Bystander', password: 'x' },
    });
    senderId = sender.id;
    receiverId = receiver.id;
    bystanderId = bystander.id;

    const chat = await prisma.chat.create({
      data: {
        type: 'GROUP',
        name: 'media-refused-test',
        createdById: senderId,
        chatUsers: {
          create: [
            { userId: senderId, role: 'OWNER' },
            { userId: receiverId, role: 'MEMBER' },
            { userId: bystanderId, role: 'MEMBER' },
          ],
        },
      },
    });
    chatId = chat.id;
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { username: { startsWith: 'mdr_' } },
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
        await prisma.chatUser.deleteMany({ where: { chatId: { in: chatIds } } });
        await prisma.chat.deleteMany({ where: { id: { in: chatIds } } });
      }
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
  });

  // IMPORTANT: собирается ЛАНИВЫМ помощником — переменные beforeAll
  // (senderId/chatId) ещё undefined на этапе тела describe.
  const makeRefusalPayload = () => ({
    userId: senderId,
    chatId,
    messageId: 'msg-mdr-1',
    reason: 'storage_full' as const,
    fileName: 'video.mp4',
    size: 42_000_000,
  });

  it('relays the refusal for a chat participant', async () => {
    const result = await executeCommand(
      'media.delivery_refused',
      makeRefusalPayload(),
      receiverId,
      managerStub,
    );
    expect(result).toEqual({ notified: true });
  });

  it('rejects an issuer who is not a chat participant', async () => {
    const outsider = await prisma.user.create({
      data: { username: `mdr_outsider_${Date.now()}`, displayName: 'Outsider', password: 'x' },
    });
    try {
      await expect(
        executeCommand('media.delivery_refused', makeRefusalPayload(), outsider.id, managerStub),
      ).rejects.toThrow();
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
    }
  });

  it('routes ONLY to the attachment author + issuer devices (not the whole chat)', async () => {
    const refusalPayload = makeRefusalPayload();
    const affected = await getAffectedUsers('media.delivery_refused', refusalPayload, receiverId);

    // Адресат — автор вложения.
    expect(affected).toContain(senderId);
    // Issuer's other devices тоже получают событие (multi-device sync).
    expect(affected).toContain(receiverId);
    // Третий участник чата НЕ узнаёт о состоянии хранилища получателя.
    expect(affected).not.toContain(bystanderId);
    expect(affected).toHaveLength(2);
  });

  it('grants permission to a chat participant and denies a stranger', async () => {
    const refusalPayload = makeRefusalPayload();
    expect(
      await checkPermission(receiverId, 'media.delivery_refused', refusalPayload),
    ).toBe(true);

    const stranger = await prisma.user.create({
      data: { username: `mdr_stranger_${Date.now()}`, displayName: 'Stranger', password: 'x' },
    });
    try {
      expect(
        await checkPermission(stranger.id, 'media.delivery_refused', refusalPayload),
      ).toBe(false);
    } finally {
      await prisma.user.delete({ where: { id: stranger.id } });
    }
  });

  it('wire schema pins reason to storage_full and validates sizes', () => {
    const schema = commandSchemas['media.delivery_refused']!;
    const refusalPayload = makeRefusalPayload();

    expect(schema.safeParse(refusalPayload).success).toBe(true);

    // reason — литерал, не произвольная строка
    expect(
      schema.safeParse({ ...refusalPayload, reason: 'because' }).success,
    ).toBe(false);
    // отрицательный размер невалиден
    expect(
      schema.safeParse({ ...refusalPayload, size: -1 }).success,
    ).toBe(false);
    // пустой адресат невалиден
    expect(
      schema.safeParse({ ...refusalPayload, userId: '' }).success,
    ).toBe(false);
  });
});

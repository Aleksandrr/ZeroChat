import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (same pattern as chat-mute.test.ts).
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../../../prisma/client.js');
const { purgeChatCompletely } = await import('../../../../services/chat-purge.js');
const { mediaFilePath, MEDIA_ROOT } = await import('../../../../services/media.js');

/**
 * purgeChatCompletely — «чат должен удаляться у обоих, с вложениями и
 * сообщениями окончательно» (директива 2026-09-23).
 *
 * Contract:
 *   - Participants captured BEFORE deletion (for the command broadcast).
 *   - Messages, legacy File rows, E2EE MediaObject rows (and their
 *     on-disk .blob files), group sender-key rows, membership rows and
 *     the chat itself are ALL gone afterwards.
 *   - MediaObject.chat is SetNull by schema — the purge must not rely on
 *     FK cascades for blobs (that was the original leak).
 */

const CLEANUP_CHAT_IDS: string[] = [];
const CLEANUP_USER_IDS: string[] = [];

async function seedPrivateChat() {
  const ts = Date.now();
  const alice = await prisma.user.create({
    data: { username: `purge_a_${ts}`, displayName: 'Alice', password: 'x' },
  });
  const bob = await prisma.user.create({
    data: { username: `purge_b_${ts}`, displayName: 'Bob', password: 'x' },
  });
  CLEANUP_USER_IDS.push(alice.id, bob.id);

  const chat = await prisma.chat.create({
    data: {
      type: 'PRIVATE',
      createdById: alice.id,
      chatUsers: {
        create: [
          { userId: alice.id, role: 'OWNER' },
          { userId: bob.id, role: 'MEMBER' },
        ],
      },
    },
  });
  CLEANUP_CHAT_IDS.push(chat.id);
  return { chatId: chat.id, aliceId: alice.id, bobId: bob.id };
}

async function makeBlob(storageKey: string): Promise<string> {
  const path = mediaFilePath(storageKey);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, 'test-blob-payload');
  return path;
}

afterEach(async () => {
  // Best-effort cleanup for failed assertions.
  if (CLEANUP_CHAT_IDS.length > 0) {
    await prisma.mediaObject.deleteMany({ where: { chatId: { in: CLEANUP_CHAT_IDS } } }).catch(() => undefined);
    await prisma.message.deleteMany({ where: { chatId: { in: CLEANUP_CHAT_IDS } } }).catch(() => undefined);
    await prisma.chatUser.deleteMany({ where: { chatId: { in: CLEANUP_CHAT_IDS } } }).catch(() => undefined);
    await prisma.chat.deleteMany({ where: { id: { in: CLEANUP_CHAT_IDS } } }).catch(() => undefined);
  }
  if (CLEANUP_USER_IDS.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: CLEANUP_USER_IDS } } }).catch(() => undefined);
  }
  CLEANUP_CHAT_IDS.length = 0;
  CLEANUP_USER_IDS.length = 0;
});

describe('purgeChatCompletely (chat.delete core)', () => {
  it('removes messages, legacy files, E2EE media blobs (DB + disk), sender keys, membership and the chat for both participants', async () => {
    const { chatId, aliceId, bobId } = await seedPrivateChat();

    // 1. A plaintext message.
    await prisma.message.create({
      data: { chatId, authorId: aliceId, content: 'hello', type: 'TEXT' },
    });

    // 2. A legacy File-backed attachment (File.messageId → Message).
    const fileMessage = await prisma.message.create({
      data: { chatId, authorId: aliceId, content: null, type: 'FILE' },
    });
    const file = await prisma.file.create({
      data: {
        filename: 'legacy.bin',
        originalName: 'legacy.bin',
        mimetype: 'application/octet-stream',
        size: 3,
        path: `${MEDIA_ROOT}/purge-legacy-test-file`,
        messageId: fileMessage.id,
      },
    });

    // 3. An E2EE MediaObject relay blob + its on-disk file.
    const storageKey = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const blobPath = await makeBlob(storageKey);
    await prisma.mediaObject.create({
      data: { ownerId: aliceId, chatId, size: 17, sha256: 'deadbeef', storageKey },
    });
    // …and a delivery-tracking row that must cascade away with the media.
    await prisma.mediaDelivery.create({
      data: { mediaId: (await prisma.mediaObject.findUniqueOrThrow({ where: { storageKey } })).id, userId: bobId, deviceId: 'purge-dev' },
    });

    // 4. Group sender-key rows (plain chatId columns, no FK to Chat).
    //    SenderKeyDistribution.deviceId → Device (FK), so seed one.
    await prisma.device.create({
      data: { deviceId: 'purge-dev-1', userId: aliceId, name: 'Purge Test', type: 'WEB' },
    });
    const skd = await prisma.senderKeyDistribution.create({
      data: {
        chatId,
        senderUserId: aliceId,
        deviceId: 'purge-dev-1',
        chainKey: 'Y2hhaW4=',
        signatureKeyPub: 'cHVi',
        signatureKeyPriv: 'cHJpdg==',
      },
    });
    await prisma.senderKeyDistributionMessage.create({
      data: {
        chatId,
        senderUserId: aliceId,
        receiverUserId: bobId,
        distributionId: skd.id,
        message: 'bXNn',
      },
    });

    const result = await purgeChatCompletely(chatId);

    // Result carries both participants for the command broadcast.
    expect(result.affectedUserIds.sort()).toEqual([aliceId, bobId].sort());
    expect(result.messageCount).toBe(2);
    expect(result.fileCount).toBe(1);
    expect(result.mediaCount).toBe(1);

    // DB: everything related is gone.
    expect(await prisma.chat.findUnique({ where: { id: chatId } })).toBeNull();
    expect(await prisma.chatUser.count({ where: { chatId } })).toBe(0);
    expect(await prisma.message.count({ where: { chatId } })).toBe(0);
    expect(await prisma.file.count({ where: { id: file.id } })).toBe(0);
    expect(await prisma.mediaObject.count({ where: { chatId } })).toBe(0);
    expect(
      await prisma.mediaDelivery.count({ where: { deviceId: 'purge-dev' } }),
    ).toBe(0);
    expect(await prisma.senderKeyDistribution.count({ where: { chatId } })).toBe(0);
    expect(await prisma.senderKeyDistributionMessage.count({ where: { chatId } })).toBe(0);

    // Disk: the E2EE blob is unlinked too (the original SetNull leak).
    await expect(
      (await import('node:fs/promises')).stat(blobPath),
    ).rejects.toThrow();
  });

  it('is a no-op-safe purge for an already-deleted chat (P2025 surfaces as a throw for the caller to map)', async () => {
    // purgeChatCompletely intentionally throws when the chat vanished
    // concurrently — the command layer maps it to a user-facing error.
    await expect(purgeChatCompletely('chat_does_not_exist')).rejects.toThrow();
  });
});

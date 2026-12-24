/**
 * Avatar encryption-at-rest (owner directive 2026-09-21).
 *
 * User and group avatars are PII-ish profile data stored in the
 * `users.avatar` / `chats.avatar` text columns. The owner wants them
 * encrypted on the server so that a raw database dump alone does not
 * reveal the images: decryption happens ONLY inside authenticated API
 * paths, on behalf of messenger users (threat model: DB / backup /
 * snapshot leakage — the running server holds the key either way).
 *
 * Reuses the server-wide AES-256-GCM envelope from
 * `utils/crypto-at-rest.ts` (ENCRYPTION_KEY + ENCRYPTION_SALT env,
 * scrypt-derived key, `enc:v1:` prefix detection).
 *
 * Semantics:
 *  - WRITE: the three avatar write paths (PATCH /users/me, group
 *    creation, chat.update command) store `encryptAtRest(dataUri)`.
 *  - READ: every API response path decrypts via `decryptAvatarField`.
 *    Values without the `enc:v1:` prefix (pre-migration rows) pass
 *    through unchanged — lazy migration is intentional.
 *  - A value that FAILS to decrypt (wrong key / tampered blob) is
 *    reported as "no avatar" instead of throwing: a damaged avatar
 *    must never break the whole chat list response.
 *  - `backfillAvatarEncryption` sweeps legacy plaintext rows once at
 *    server startup (idempotent — `encryptAtRest` skips prefixed
 *    values, the sweep skips rows it cannot parse).
 */

import { prisma } from '../prisma/client.js';
import { decryptAtRest, encryptAtRest, isEncrypted } from '../utils/crypto-at-rest.js';
import { logger } from '../utils/logger.js';

/**
 * Prepare an avatar data-URI for storage: encrypt unless the value is
 * already in the encrypted envelope format (idempotent).
 */
export function encryptAvatarField(dataUri: string): string {
  return isEncrypted(dataUri) ? dataUri : encryptAtRest(dataUri);
}

/**
 * Decrypt an avatar column value for an API response.
 *
 * Returns `null` for null/empty, passes pre-migration plaintext through
 * as-is, and swallows decryption failures (logged, avatar reported as
 * absent) so one damaged row cannot take down a whole chat-list read.
 */
export function decryptAvatarField(stored: string | null | undefined): string | null {
  if (stored === null || stored === undefined || stored === '') return null;
  if (!isEncrypted(stored)) return stored;
  try {
    return decryptAtRest(stored);
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      '[avatar-at-rest] Failed to decrypt avatar column — treating as no avatar',
    );
    return null;
  }
}

/**
 * One-time idempotent sweep: encrypt legacy plaintext avatar rows so a
 * fresh DB backup is fully ciphertext. Best-effort by design — a failure
 * here must never block server startup.
 */
export async function backfillAvatarEncryption(): Promise<{ users: number; chats: number }> {
  const result = { users: 0, chats: 0 };

  try {
    const users = await prisma.user.findMany({
      where: { avatar: { not: null } },
      select: { id: true, avatar: true },
    });
    for (const user of users) {
      if (!user.avatar || isEncrypted(user.avatar)) continue;
      try {
        // Validate-ish guard: only encrypt values that look like avatar
        // data (data-URI) — anything else (legacy URL junk) still gets
        // encrypted verbatim; there is no plaintext contract to keep.
        await prisma.user.update({
          where: { id: user.id },
          data: { avatar: encryptAvatarField(user.avatar) },
        });
        result.users++;
      } catch (error) {
        logger.warn({ err: error, userId: user.id }, '[avatar-at-rest] user backfill row failed');
      }
    }

    const chats = await prisma.chat.findMany({
      where: { avatar: { not: null } },
      select: { id: true, avatar: true },
    });
    for (const chat of chats) {
      if (!chat.avatar || isEncrypted(chat.avatar)) continue;
      try {
        await prisma.chat.update({
          where: { id: chat.id },
          data: { avatar: encryptAvatarField(chat.avatar) },
        });
        result.chats++;
      } catch (error) {
        logger.warn({ err: error, chatId: chat.id }, '[avatar-at-rest] chat backfill row failed');
      }
    }
  } catch (error) {
    logger.error({ err: error }, '[avatar-at-rest] backfill sweep failed (non-fatal)');
  }

  if (result.users > 0 || result.chats > 0) {
    logger.info(result, '[avatar-at-rest] legacy plaintext avatars encrypted');
  }
  return result;
}

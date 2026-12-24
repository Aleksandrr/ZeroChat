/**
 * Zod validation schemas for every command type.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11): the wire
 * contract of the command bus, independent of execution logic.
 */
import type { CommandType } from '../../types.js';
import { UserRole } from '../../../types/index.js';
import { z } from 'zod';

export const commandSchemas: Record<CommandType, z.ZodSchema> = {
  'message.delete': z.object({
    messageId: z.string().min(1),
    chatId: z.string().min(1),
    deleteForEveryone: z.boolean(),
  }),
  'message.edit': z.object({
    messageId: z.string().min(1),
    chatId: z.string().min(1),
    content: z.string().max(10000),
    editTimestamp: z.number().int(),
    // Forward-compat: client may include the expected author so the
    // server can reject edits to messages the issuer did not author.
    // For delivered messages (not stored on server) ownership is
    // additionally verified on the receiving client by comparing
    // issuer.userId with the message's senderId.
    expectedAuthorId: z.string().min(1).optional(),
  }),
  'message.pin': z.object({
    messageId: z.string().min(1),
    chatId: z.string().min(1),
    pinTimestamp: z.number().int(),
  }),
  'message.unpin': z.object({
    messageId: z.string().min(1),
    chatId: z.string().min(1),
  }),
  'message.react': z.object({
    messageId: z.string().min(1),
    chatId: z.string().min(1),
    emoji: z.string().max(10),
    add: z.boolean(),
    // C3 (spoofing fix): optional for backward compat. When present,
    // the permission layer verifies `userId === issuerId`. Newer
    // clients should omit this field — the server uses the
    // authenticated issuer instead.
    userId: z.string().min(1).optional(),
  }),
  'message.unreact': z.object({
    messageId: z.string().min(1),
    chatId: z.string().min(1),
    emoji: z.string().max(10),
    userId: z.string().min(1), // ID пользователя, чью реакцию снимаем
  }),
  // 'message.reply' удалён (#63): реплаи ездят в payload сообщений
  // (replyTo у sendGroupMessage/sendMultiDeviceMessage), команда не
  // отправлялась ни одним клиентом.

  // === Scheduled (delayed) messages ===
  // The envelope is pre-encrypted client-side (same path as a live send):
  // per-device double-ratchet copies for private chats, sender-key
  // ciphertext + SKDM for groups. The server only delays delivery.
  'message.schedule': z.object({
    chatId: z.string().min(1),
    messageId: z.string().min(1).max(100),
    kind: z.enum(['private', 'group']),
    sendAt: z.number().int().positive(),
    recipientId: z.string().min(1).optional(),
    recipientMessages: z
      .array(
        z.object({
          deviceId: z.number().int(),
          content: z.string().min(1).max(70_000),
          messageType: z.number().int(),
        }),
      )
      .max(100)
      .optional(),
    senderMessages: z
      .array(
        z.object({
          deviceId: z.number().int(),
          content: z.string().min(1).max(70_000),
          messageType: z.number().int(),
        }),
      )
      .max(100)
      .optional(),
    content: z.string().min(1).max(70_000).optional(),
    senderKeyId: z.string().max(255).optional(),
    senderKeyDistribution: z.string().max(200_000).optional(),
    replyTo: z.string().min(1).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  'message.schedule_cancel': z.object({
    chatId: z.string().min(1),
    messageId: z.string().min(1).max(100),
  }),

  'chat.delete': z.object({
    chatId: z.string().min(1),
    deleteMessages: z.boolean(),
  }),
  'chat.leave': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
  }),
  'chat.update': z.object({
    chatId: z.string().min(1),
    updates: z.object({
      name: z.string().max(100).optional(),
      // Avatar system: data-URI only (no external URLs — privacy: no
      // third-party image fetches / IP leaks). Semantic validation
      // (magic bytes + size) lives in updateChat via validateAvatar.
      avatar: z.string().max(70_000).regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/).optional().or(z.literal('')),
      description: z.string().max(500).optional(),
      // GV2 access controls (feature 2026-12-23): OWNER-only in the
      // handler; schema accepts the wire enum.
      attributesAccess: z.enum(['OWNER_ONLY', 'ADMIN_AND_OWNER', 'ALL_MEMBERS']).optional(),
      memberAddAccess: z.enum(['OWNER_ONLY', 'ADMIN_AND_OWNER', 'ALL_MEMBERS']).optional(),
      inviteLinkAccess: z.enum(['ADMIN_AND_OWNER', 'ALL_MEMBERS', 'DISABLED']).optional(),
    }),
  }),
  'chat.mute': z.object({
    chatId: z.string().min(1),
    mutedUntil: z.string().datetime().optional().or(z.null()),
  }),
  'chat.unmute': z.object({ chatId: z.string().min(1) }),
  'chat.pin': z.object({ chatId: z.string().min(1) }),
  'chat.unpin': z.object({ chatId: z.string().min(1) }),
  'chat.archive': z.object({ chatId: z.string().min(1) }),
  'chat.unarchive': z.object({ chatId: z.string().min(1) }),

  'folder.create': z.object({
    name: z.string().max(50),
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
    order: z.number().int().min(0),
  }),
  'folder.update': z.object({
    folderId: z.string().min(1),
    updates: z.object({
      name: z.string().max(50).optional(),
      color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().or(z.string().length(0)),
      order: z.number().int().min(0).optional(),
    }),
  }),
  'folder.delete': z.object({
    folderId: z.string().min(1),
    moveChatsTo: z.string().min(1).optional().or(z.null()),
  }),
  'folder.add_chat': z.object({
    folderId: z.string().min(1),
    chatId: z.string().min(1),
  }),
  'folder.remove_chat': z.object({
    folderId: z.string().min(1),
    chatId: z.string().min(1),
  }),
  'folder.reorder': z.object({
    folderId: z.string().min(1),
    newOrder: z.number().int().min(0),
  }),

  'participant.add': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
    role: z.nativeEnum(UserRole).optional(),
  }),
  'participant.remove': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
  }),
  'participant.role_update': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
    newRole: z.nativeEnum(UserRole),
  }),

  // ==================== GV2 private groups (feature 2026-12-23) ====================
  'participant.accept': z.object({
    chatId: z.string().min(1),
  }),
  'participant.decline': z.object({
    chatId: z.string().min(1),
  }),
  'participant.ban': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
    reason: z.string().max(200).optional(),
  }),
  'participant.unban': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
  }),

  'system.clear_chat': z.object({
    chatId: z.string().min(1),
    clearFor: z.enum(['me', 'everyone']),
  }),
  // system.export_chat and system.report_message were REMOVED (directive
  // 2026-09-24, #62): export is client-side now (E2EE — server has no
  // plaintext), reports have no moderation inbox to go to.

  'system.participant_joined': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
    username: z.string().min(1),
    joinedAt: z.number().int(),
    inviterId: z.string().min(1).optional(),
  }),
  'system.participant_left': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
    username: z.string().min(1),
    leftAt: z.number().int(),
    reason: z.enum(['left_voluntarily', 'removed_by_admin', 'banned']),
    removedBy: z.string().min(1).optional(),
  }),
  'system.participant_invited': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
    username: z.string().min(1),
    invitedAt: z.number().int(),
    inviterId: z.string().min(1),
  }),
  'system.participant_unbanned': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
    unbannedBy: z.string().min(1),
    unbannedAt: z.number().int(),
  }),
  'system.role_changed': z.object({
    chatId: z.string().min(1),
    userId: z.string().min(1),
    username: z.string().min(1),
    oldRole: z.nativeEnum(UserRole),
    newRole: z.nativeEnum(UserRole),
    changedBy: z.string().min(1),
    changedAt: z.number().int(),
  }),
  'system.chat_created': z.object({
    chatId: z.string().min(1),
    chatType: z.enum(['PRIVATE', 'GROUP']),
    name: z.string().max(100).optional(),
    createdBy: z.object({
      userId: z.string().min(1),
      username: z.string().min(1),
    }),
    createdAt: z.number().int(),
  }),

  'device.verification_request': z.object({
    newDeviceId: z.string().min(1),
    newDeviceName: z.string().max(100).optional(),
  }),

  'media.delivery_refused': z.object({
    // Адресат уведомления — автор вложения (маршрутизация только к нему).
    userId: z.string().min(1),
    chatId: z.string().min(1),
    messageId: z.string().min(1),
    reason: z.literal('storage_full'),
    fileName: z.string().max(255).optional(),
    size: z.number().int().positive().optional(),
  }),
};

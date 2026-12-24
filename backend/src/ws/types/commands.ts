/**
 * Command bus: envelope, issuer, ack/event/error payloads and every typed command payload.
 *
 * Extracted from ws/types.ts (RULES.md §1.11).
 */

import type { UserRole } from '../../types/index.js';

// ==================== Command Bus Types ====================

// Command priority levels
export type CommandPriority = 'low' | 'normal' | 'high' | 'critical';

// Command issuer metadata
export interface CommandIssuer {
  userId: string;
  deviceId: string;
  signalDeviceId?: number; // For E2EE (Signal Protocol device ID)
  /** Роль issuer в чате команды — проставляется ТОЛЬКО сервером в
   *  broadcastCommandEvent (GROUP/CHANNEL-чаты). Модерационная проверка
   *  E2EE-клиентов: получатели message.delete чужого сообщения сверяют
   *  issuer.chatRole с ролью автора (ws-command-message-ops.ts). Клиент
   *  это поле не заполняет — server-authoritative, как и issuer.userId. */
  chatRole?: 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER';
}

// Command metadata
export interface CommandMetadata {
  version: number;
  issuer: CommandIssuer;
  priority: CommandPriority;
  encrypted?: boolean; // Whether payload is E2EE encrypted
  createdAt: number;
}

// Command types (23 types)
export type CommandType =
  // === Messages ===
  | 'message.delete'
  | 'message.edit'
  | 'message.pin'
  | 'message.unpin'
  | 'message.react'
  | 'message.unreact'
  | 'message.schedule'
  | 'message.schedule_cancel'
  
  // === Chats ===
  | 'chat.delete'
  | 'chat.leave'
  | 'chat.update'
  | 'chat.mute'
  | 'chat.unmute'
  | 'chat.pin'
  | 'chat.unpin'
  | 'chat.archive'
  | 'chat.unarchive'
  
  // === Chat Folders ===
  | 'folder.create'
  | 'folder.update'
  | 'folder.delete'
  | 'folder.add_chat'
  | 'folder.remove_chat'
  | 'folder.reorder'
  
   // === Participants ===
   | 'participant.add'
   | 'participant.remove'
   | 'participant.role_update'
   // GV2 private groups (feature 2026-12-23)
   | 'participant.accept'
   | 'participant.decline'
   | 'participant.ban'
   | 'participant.unban'
   
   // === Device ===
   | 'device.verification_request'  // Запрос на генерацию кода верификации

   // === Media ===
   | 'media.delivery_refused'  // Устройство получателя не смогло принять вложение (квота хранилища)

   // === System (manual) ===
  | 'system.clear_chat'
  // system.export_chat / system.report_message removed (directive
  // 2026-09-24, #62): export is client-side (E2EE), no moderation inbox.
  
  // === System (automatic events) ===
  | 'system.participant_joined'
  | 'system.participant_left'
  | 'system.role_changed'
  | 'system.chat_created'
  // GV2 private groups (feature 2026-12-23)
  | 'system.participant_invited'
  | 'system.participant_unbanned';

// Command payloads (union type)
export type CommandPayload =
  // === Messages ===
  | MessageDeletePayload
  | MessageEditPayload
  | MessagePinPayload
  | MessageUnpinPayload
  | MessageReactPayload
  | MessageUnreactPayload
  | MessageSchedulePayload
  | MessageScheduleCancelPayload
  
  // === Chats ===
  | ChatDeletePayload
  | ChatLeavePayload
  | ChatUpdatePayload
  | ChatMutePayload
  | ChatUnmutePayload
  | ChatPinPayload
  | ChatUnpinPayload
  | ChatArchivePayload
  | ChatUnarchivePayload
  
  // === Chat Folders ===
  | FolderCreatePayload
  | FolderUpdatePayload
  | FolderDeletePayload
  | FolderAddChatPayload
  | FolderRemoveChatPayload
  | FolderReorderPayload
  
   // === Participants ===
   | ParticipantAddPayload
   | ParticipantRemovePayload
   | ParticipantRoleUpdatePayload
   // GV2 private groups (feature 2026-12-23)
   | ParticipantAcceptPayload
   | ParticipantDeclinePayload
   | ParticipantBanPayload
   | ParticipantUnbanPayload
   
   // === Device ===
   | DeviceVerificationRequestPayload

   // === Media ===
   | MediaDeliveryRefusedPayload

   // === System (manual) ===
  | SystemClearChatPayload
  
  // === System (automatic) ===
  | SystemParticipantJoinedPayload
  | SystemParticipantLeftPayload
  | SystemRoleChangedPayload
  | SystemChatCreatedPayload
  // GV2 private groups (feature 2026-12-23)
  | SystemParticipantInvitedPayload
  | SystemParticipantUnbannedPayload;

// Unified command message
export interface CommandMessage {
  commandId: string; // UUID (client-generated)
  command: CommandType;
  payload: CommandPayload;
  metadata: CommandMetadata;
}

// Command acknowledgment payload
export interface CommandAckPayload {
  commandId: string;
  commandType: string;
  status: 'received' | 'executed' | 'failed';
  error?: {
    code: string;
    message: string;
  };
  result?: unknown;
  executedAt: number;
}

// Command event payload (broadcast to affected users)
export interface CommandEventPayload {
  commandId: string;
  commandType: string;
  issuer: CommandIssuer;
  timestamp: number;
  payload: CommandPayload;
  result?: unknown;
}

// Command error payload
export interface CommandErrorPayload {
  commandId: string;
  commandType: string;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  timestamp: number;
}

// ==================== Command Payload Types ====================

// === Message Commands ===

export interface MessageDeletePayload {
  messageId: string;
  chatId: string;
  deleteForEveryone: boolean; // true = delete for all, false = only for self
}

export interface MessageEditPayload {
  messageId: string;
  chatId: string;
  content: string;
  editTimestamp: number;
  /**
   * Optional authorship claim. When present, the server uses it as an
   * additional ownership check for delivered messages (which the
   * server does not store). For pending messages, the server
   * authoritatively checks the stored `authorId`.
   */
  expectedAuthorId?: string;
}

export interface MessagePinPayload {
  messageId: string;
  chatId: string;
  pinTimestamp: number;
}

export interface MessageUnpinPayload {
  messageId: string;
  chatId: string;
}

export interface MessageReactPayload {
  messageId: string;
  chatId: string;
  emoji: string;
  add: boolean; // true = add, false = remove
  /**
   * ID пользователя, поставившего реакцию. Optional for forward-compat:
   * newer clients SHOULD omit this — the server uses the authenticated
   * issuer instead. When present, the permission layer verifies
   * `userId === issuerId` to prevent spoofing.
   */
  userId?: string;
}

export interface MessageUnreactPayload {
  messageId: string;
  chatId: string;
  emoji: string;
  userId: string; // ID пользователя, чью реакцию снимаем (должен совпадать с текущим пользователем)
}


// === Scheduled (delayed) messages ===

/** Per-device encrypted copy (private chats) — same shape as the raw
 * multi-device WS message, produced by the SAME client-side encryption
 * path at SCHEDULE time. The server never sees the plaintext. */
export interface ScheduledDeviceMessage {
  deviceId: number; // Signal device id of the recipient device
  content: string; // Base64 ciphertext
  messageType: number;
}

export interface MessageSchedulePayload {
  chatId: string;
  /** Client-generated logical message id — reused in the delivered
   * envelopes so every author device can reconcile its local copy. */
  messageId: string;
  kind: 'private' | 'group';
  /** Epoch milliseconds. Bounded: [now + 10s, now + 30 days]. */
  sendAt: number;
  /** PRIVATE kind only. */
  recipientId?: string;
  recipientMessages?: ScheduledDeviceMessage[];
  senderMessages?: ScheduledDeviceMessage[];
  /** GROUP kind only. */
  content?: string; // Base64 sender-key ciphertext
  senderKeyId?: string;
  senderKeyDistribution?: string;
  replyTo?: string;
  metadata?: Record<string, unknown>;
}

export interface MessageScheduleCancelPayload {
  chatId: string;
  messageId: string;
}

// === Chat Commands ===

export interface ChatDeletePayload {
  chatId: string;
  deleteMessages: boolean; // Whether to delete messages too
}

export interface ChatLeavePayload {
  chatId: string;
  userId: string; // Who is leaving (for group chats)
}

export interface ChatUpdatePayload {
  chatId: string;
  updates: {
    name?: string;
    avatar?: string | null; // data-URI; '' from the wire is normalized to null
    description?: string;
    // GV2 access controls (feature 2026-12-23). Only the OWNER may change
    // these (GV2 "attributes" right) — enforced in updateChat.
    attributesAccess?: 'OWNER_ONLY' | 'ADMIN_AND_OWNER' | 'ALL_MEMBERS';
    memberAddAccess?: 'OWNER_ONLY' | 'ADMIN_AND_OWNER' | 'ALL_MEMBERS';
    inviteLinkAccess?: 'ADMIN_AND_OWNER' | 'ALL_MEMBERS' | 'DISABLED';
  };
}

export interface ChatMutePayload {
  chatId: string;
  mutedUntil?: string | null; // ISO timestamp or null (mute forever)
}

export interface ChatUnmutePayload {
  chatId: string;
}

export interface ChatPinPayload {
  chatId: string;
}

export interface ChatUnpinPayload {
  chatId: string;
}

export interface ChatArchivePayload {
  chatId: string;
}

export interface ChatUnarchivePayload {
  chatId: string;
}

// === Chat Folder Commands ===

export interface FolderCreatePayload {
  name: string;
  color?: string; // HEX color
  order: number;
}

export interface FolderUpdatePayload {
  folderId: string;
  updates: {
    name?: string;
    color?: string;
    order?: number;
  };
}

export interface FolderDeletePayload {
  folderId: string;
  moveChatsTo?: string | null; // Folder ID to move chats to, or null to delete
}

export interface FolderAddChatPayload {
  folderId: string;
  chatId: string;
}

export interface FolderRemoveChatPayload {
  folderId: string;
  chatId: string;
}

export interface FolderReorderPayload {
  folderId: string;
  newOrder: number;
}

// === Participant Commands ===

export interface ParticipantAddPayload {
  chatId: string;
  userId: string;
  role?: UserRole; // Default: MEMBER
}

export interface ParticipantRemovePayload {
  chatId: string;
  userId: string;
}

export interface ParticipantRoleUpdatePayload {
  chatId: string;
  userId: string;
  newRole: UserRole;
}

// GV2 private groups (feature 2026-12-23):

/** Invited member accepts their pending membership. */
export interface ParticipantAcceptPayload {
  chatId: string;
}

/** Invited member declines (removes the pending membership row). */
export interface ParticipantDeclinePayload {
  chatId: string;
}

/** Ban a user from the group (removes membership + blocks re-entry). */
export interface ParticipantBanPayload {
  chatId: string;
  userId: string;
  reason?: string; // max 200 chars (schema)
}

/** Lift a ban. */
export interface ParticipantUnbanPayload {
  chatId: string;
  userId: string;
}

// === System Commands (manual) ===

export interface SystemClearChatPayload {
  chatId: string;
  clearFor: 'me' | 'everyone'; // Clear for self or for all participants
}

// === System Commands (automatic events) ===

export interface SystemParticipantJoinedPayload {
  chatId: string;
  userId: string;
  username: string;
  joinedAt: number;
  inviterId?: string; // Who invited (if via invite)
}

export interface SystemParticipantLeftPayload {
  chatId: string;
  userId: string;
  username: string;
  leftAt: number;
  reason: 'left_voluntarily' | 'removed_by_admin' | 'banned';
  removedBy?: string; // Who removed (if removed_by_admin)
}

// GV2 private groups (feature 2026-12-23):
export interface SystemParticipantInvitedPayload {
  chatId: string;
  userId: string; // The invited user
  username: string;
  invitedAt: number;
  inviterId: string;
}

export interface SystemParticipantUnbannedPayload {
  chatId: string;
  userId: string; // The unbanned user
  unbannedBy: string;
  unbannedAt: number;
}

export interface SystemRoleChangedPayload {
  chatId: string;
  userId: string;
  username: string;
  oldRole: UserRole;
  newRole: UserRole;
  changedBy: string; // Who changed the role
  changedAt: number;
}

export interface SystemChatCreatedPayload {
  chatId: string;
  chatType: 'PRIVATE' | 'GROUP';
  name?: string;
  createdBy: {
    userId: string;
    username: string;
  };
  createdAt: number;
}

// === Device Commands ===

export interface DeviceVerificationRequestPayload {
  newDeviceId: string;      // UUID нового устройства
  newDeviceName?: string;   // Имя нового устройства (опционально)
}

// === Media Commands ===

/**
 * Устройство получателя отказалось принимать вложение (хранилище
 * девайса заполнено — директива владельца 2026-09-19: квота
 * хранения только на девайсах, сервер = транзитный релей).
 *
 * Отправляется ПОЛУЧАТЕЛЕМ через командную шину; маршрутизация —
 * ТОЛЬКО автору вложения (payload.userId) + собственные другие
 * устройства отправителя команды (issuer). Сервер проверяет, что
 * issuer является участником чата, и ретранслирует событие как есть.
 */
export interface MediaDeliveryRefusedPayload {
  /** Автор вложения — адресат уведомления (маршрутизация). */
  userId: string;
  chatId: string;
  messageId: string;
  reason: 'storage_full';
  fileName?: string;   // Имя вложения для тоста (не для хранения)
  size?: number;       // Размер вложения в байтах
}

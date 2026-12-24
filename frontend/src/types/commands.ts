/**
 * Command Bus types — command envelopes, per-command payloads, acks and
 * events. Decomposed from types/index.ts (RULES.md §1.11).
 */

import type { UserRole } from './core';

// ==================== Command Bus Types ====================

export type CommandPriority = 'low' | 'normal' | 'high' | 'critical';

export type CommandAckStatus = 'received' | 'executed' | 'failed';

export type CommandType =
  // === Сообщения ===
  | 'message.delete'
  | 'message.edit'
  | 'message.pin'
  | 'message.unpin'
  | 'message.react'
  | 'message.unreact'
  | 'message.schedule'
  | 'message.schedule_cancel'

  // === Чаты ===
  | 'chat.delete'
  | 'chat.leave'
  | 'chat.update'
  | 'chat.mute'
  | 'chat.unmute'
  | 'chat.pin'
  | 'chat.unpin'
  | 'chat.archive'
  | 'chat.unarchive'

  // === Папки чатов ===
  | 'folder.create'
  | 'folder.update'
  | 'folder.delete'
  | 'folder.add_chat'
  | 'folder.remove_chat'
  | 'folder.reorder'

  // === Участники ===
  | 'participant.add'
  | 'participant.remove'
  | 'participant.role_update'
  // GV2 private groups (feature 2026-12-23)
  | 'participant.accept'
  | 'participant.decline'
  | 'participant.ban'
  | 'participant.unban'

  // === Системные (ручные) ===
  | 'system.clear_chat'
  // system.export_chat / system.report_message удалены (директива
  // 2026-09-24, #62): экспорт чата собирается на клиенте, жалобам нет адресата.

  // === Системные (автоматические) ===
  | 'system.participant_joined'
  | 'system.participant_left'
  | 'system.role_changed'
  | 'system.chat_created'
  // GV2 private groups (feature 2026-12-23)
  | 'system.participant_invited'
  | 'system.participant_unbanned'

  // === Устройства ===
  | 'device.verification_request'

  // === Медиа ===
  | 'media.delivery_refused';

// Command Issuer Metadata
export interface CommandIssuer {
  userId: string;
  deviceId: string;
  signalDeviceId?: number;
  /** Роль issuer в чате команды — проставляется ТОЛЬКО сервером
   *  (broadcastCommandEvent, GROUP/CHANNEL). Модерационная проверка
   *  message.delete чужого сообщения: ws-command-message-ops.ts. */
  chatRole?: 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER';
}

// Command Metadata
export interface CommandMetadata {
  version: number;
  issuer: CommandIssuer;
  priority: CommandPriority;
  encrypted?: boolean;
  createdAt: number;
}

// Base Command Message
export interface CommandMessage<P extends CommandPayload = CommandPayload> {
  commandId: string;
  command: CommandType;
  payload: P;
  metadata: CommandMetadata;
}

// Encrypted Payload Wrapper
export interface EncryptedPayload {
  encryptedBase64: string;
  encryptionType: 'signal_pqxdh';
  /**
   * ROUTING HINT for the server (readable, NOT part of the encrypted body):
   * the server cannot decrypt the payload, so without this hint it has no
   * way to know which chat's participants should receive the command_event.
   * The chatId is metadata (already visible to the server via chat
   * membership tables) — putting it in the clear does not leak message
   * content, only routing context the server legitimately owns.
   */
  routingChatId?: string;
  /** Explicit recipient override (rare; defaults to chat participants). */
  routingUserId?: string;
}

// ========== Message Payloads ==========
export interface MessageDeletePayload {
  messageId: string;
  chatId: string;
  deleteForEveryone: boolean;
}

export interface MessageEditPayload {
  messageId: string;
  chatId: string;
  content: string;
  editTimestamp: number;
}

export interface MessagePinPayload {
  messageId: string;
  chatId: string;
  pinTimestamp: number;
}

export interface MessageReactPayload {
  messageId: string;
  chatId: string;
  emoji: string;
  add: boolean;
  userId: string; // ID пользователя, поставившего реакцию
}

export interface MessageUnreactPayload {
  messageId: string;
  chatId: string;
  emoji: string;
  userId: string; // ID пользователя, чью реакцию снимаем (должен совпадать с текущим пользователем)
}

// message.reply / MessageReplyPayload удалены (директива «вычищаем лишнее
// api», #63): реплаи ездят в payload сообщений (replyTo у send-функций),
// команда не отправлялась ни одним клиентом.

// ========== Scheduled (delayed) messages ==========

/** Per-device encrypted copy (private chats) — produced by the SAME
 * client-side encryption path as a live send, at SCHEDULE time. */
export interface ScheduledDeviceMessage {
  deviceId: number;
  content: string;
  messageType: number;
}

export interface MessageSchedulePayload {
  chatId: string;
  messageId: string;
  kind: 'private' | 'group';
  sendAt: number;
  recipientId?: string;
  recipientMessages?: ScheduledDeviceMessage[];
  senderMessages?: ScheduledDeviceMessage[];
  content?: string;
  senderKeyId?: string;
  senderKeyDistribution?: string;
  replyTo?: string;
  metadata?: Record<string, unknown>;
}

export interface MessageScheduleCancelPayload {
  chatId: string;
  messageId: string;
}

// ========== Chat Payloads ==========
export interface ChatDeletePayload {
  chatId: string;
  deleteMessages: boolean;
}

export interface ChatLeavePayload {
  chatId: string;
  userId: string;
}

export interface ChatUpdatePayload {
  chatId: string;
  updates: {
    name?: string;
    avatar?: string;
    description?: string;
  };
}

export interface ChatMutePayload {
  chatId: string;
  mutedUntil?: string | null;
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

// ========== Folder Payloads ==========
export interface FolderCreatePayload {
  name: string;
  color?: string;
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
  moveChatsTo?: string | null;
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

// ========== Participant Payloads ==========
export interface ParticipantAddPayload {
  chatId: string;
  userId: string;
  role?: UserRole;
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

// ========== GV2 private groups (feature 2026-12-23) ==========
export interface ParticipantAcceptPayload {
  chatId: string;
}

export interface ParticipantDeclinePayload {
  chatId: string;
}

export interface ParticipantBanPayload {
  chatId: string;
  userId: string;
  reason?: string;
}

export interface ParticipantUnbanPayload {
  chatId: string;
  userId: string;
}

// ========== System Payloads ==========
export interface SystemClearChatPayload {
  chatId: string;
  clearFor: 'me' | 'everyone';
}

// SystemExportChatPayload / SystemReportMessagePayload удалены
// (директива 2026-09-24, #62): экспорт чата — клиентский (lib/export),
// жалобам на сообщения нет адресата.

// ========== System Event Payloads (auto) ==========
export interface SystemParticipantJoinedPayload {
  chatId: string;
  userId: string;
  username: string;
  joinedAt: number;
  inviterId?: string;
}

// GV2 private groups (feature 2026-12-23):
export interface SystemParticipantInvitedPayload {
  chatId: string;
  userId: string;
  username: string;
  invitedAt: number;
  inviterId: string;
}

export interface SystemParticipantUnbannedPayload {
  chatId: string;
  userId: string;
  unbannedBy: string;
  unbannedAt: number;
}

export interface SystemParticipantLeftPayload {
  chatId: string;
  userId: string;
  username: string;
  leftAt: number;
  reason: 'left_voluntarily' | 'removed_by_admin' | 'banned';
  removedBy?: string;
}

export interface SystemRoleChangedPayload {
  chatId: string;
  userId: string;
  username: string;
  oldRole: UserRole;
  newRole: UserRole;
  changedBy: string;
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

// ========== Media Payloads ==========

/**
 * Устройство получателя отказалось принимать вложение (хранилище
 * девайса заполнено — директива владельца 2026-09-19). Отправляется
 * получателем через командную шину; маршрутизация — только автору
 * вложения (payload.userId) + другие устройства отправителя команды.
 */
export interface MediaDeliveryRefusedPayload {
  /** Автор вложения — адресат уведомления (маршрутизация). */
  userId: string;
  chatId: string;
  messageId: string;
  reason: 'storage_full';
  fileName?: string;
  size?: number;
}

// Union type for all payloads
export type CommandPayload =
  // Messages
  | MessageDeletePayload
  | MessageEditPayload
  | MessagePinPayload
  | MessageReactPayload
  | MessageUnreactPayload
  | MessageSchedulePayload
  | MessageScheduleCancelPayload
  // Chats
  | ChatDeletePayload
  | ChatLeavePayload
  | ChatUpdatePayload
  | ChatMutePayload
  | ChatUnmutePayload
  | ChatPinPayload
  | ChatUnpinPayload
  | ChatArchivePayload
  | ChatUnarchivePayload
  // Folders
  | FolderCreatePayload
  | FolderUpdatePayload
  | FolderDeletePayload
  | FolderAddChatPayload
  | FolderRemoveChatPayload
  | FolderReorderPayload
  // Participants
  | ParticipantAddPayload
  | ParticipantRemovePayload
  | ParticipantRoleUpdatePayload
  // GV2 private groups (feature 2026-12-23)
  | ParticipantAcceptPayload
  | ParticipantDeclinePayload
  | ParticipantBanPayload
  | ParticipantUnbanPayload
  // System (manual)
  | SystemClearChatPayload
  // System (auto)
  | SystemParticipantJoinedPayload
  | SystemParticipantLeftPayload
  | SystemRoleChangedPayload
  | SystemChatCreatedPayload
  // Media
  | MediaDeliveryRefusedPayload;

// ========== Command Ack & Event ==========
export interface CommandAckPayload {
  commandId: string;
  commandType: string;
  status: CommandAckStatus;
  error?: {
    code: string;
    message: string;
  };
  result?: unknown;
  executedAt: number;
}

export interface CommandEventPayload {
  commandId: string;
  commandType: string;
  issuer: CommandIssuer;
  timestamp: number;
  payload: CommandPayload;
  result?: unknown;
}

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

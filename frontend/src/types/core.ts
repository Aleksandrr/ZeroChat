/**
 * Core domain types — chats, messages, users, attachments.
 * Decomposed from types/index.ts (RULES.md §1.11); public surface
 * preserved via the types/index barrel.
 */

// ==================== Chat Types ====================

export type ChatType = 'private' | 'group' | 'system' | 'favorites';

 export interface Chat {
   id: string;
   name?: string | undefined;
   type: ChatType;
   avatar?: string | undefined;
   participants: User[];
   lastMessage?: LastMessageInfo | undefined;
   unreadCount?: number | undefined;
   isPinned?: boolean | undefined;
   isMuted?: boolean | undefined;
   mutedUntil?: number | string | null | undefined; // Timestamp when mute expires
   isArchived?: boolean | undefined;
  isSystem?: boolean | undefined;  // Системный чат ZeroChat
  isFavorites?: boolean | undefined; // Избранное (Saved Messages)
  // Folder support (Command Bus)
  folderId?: string | undefined;
  // Group-specific fields
  isGroup?: boolean | undefined;
   requireApproval?: boolean | undefined;
   historyAccess?: HistoryAccess | undefined;
   createdById?: string | undefined;
   inviteCode?: string | undefined;
   inviteCodeExpiresAt?: string | undefined;
   description?: string | null | undefined;
   // GV2 private groups (feature 2026-12-23): my membership status —
   // PENDING invitees see an accept/decline banner instead of the composer.
   myStatus?: 'ACTIVE' | 'PENDING' | undefined;
    createdAt: string;
    updatedAt: string;
    // Virtual chat flag (chat not yet created on server)
    isVirtual?: boolean | undefined;
  }

export interface LastMessageInfo {
  id: string;
  content: string | null;  // Prisma String? может вернуть null
  senderId: string;
  chatId?: string | undefined;
  type?: MessageType | undefined;
  status?: MessageStatus | undefined;
  createdAt: string;
  timestamp?: string | undefined;
  attachments?: Attachment[] | undefined;
}

export interface Message {
  id: string;
  chatId: string;
  senderId: string;
  content: string;
  type: MessageType;
  status: MessageStatus;
  createdAt: string;
  sender?: User | undefined;
  senderUsername?: string | undefined; // Direct username access (populated from stored message)
  replyTo?: string | undefined;
  replyToOriginalSenderId?: string | undefined; // Original sender ID when replying to a forwarded message
  reactions?: Reaction[] | undefined;
  attachments?: Attachment[] | undefined;
  isEdited?: boolean | undefined;
  isPinned?: boolean | undefined;
  pinnedAt?: number | undefined;
  metadata?: Record<string, unknown> | undefined; // Для системных сообщений с дополнительной информацией
}

export type MessageType = 'TEXT' | 'IMAGE' | 'FILE' | 'AUDIO' | 'VIDEO' | 'SYSTEM';

// U7: MessageStatus is the union of all variants that have historically been
// written to storage / received from the server. Callers should normalize via
// `normalizeMessageStatus` (see MessageBubble.tsx) before branching on a
// specific value — the canonical normalized form is lowercase.
export type MessageStatus =
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'SENDING'
  | 'FAILED'
  | 'SCHEDULED'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'scheduled';

// ==================== User Types ====================

export interface User {
  id: string;
  username: string;
  displayName?: string | undefined;
  avatar?: string | undefined;
  status?: UserStatus | undefined;
  lastSeen?: string | undefined;
  createdAt?: string | undefined;
  // Signal Protocol fields
  deviceId?: number | undefined;
  needsSession?: boolean | undefined;
  // Групповая роль участника (только в Chat.participants групповых чатов —
  // маппится chat-service из backend-поля role; в приватных чатах и
  // прочих контекстах отсутствует). Используется модерацией (итерация #56)
  // и админ-UI группы.
  role?: UserRole | undefined;
  // Privacy flags (feature: privacy): присутствуют в auth-ответах
  // (/auth/login, /auth/register, /auth/me) и в data PATCH /users/me;
  // серверно-энфорсимые, гидратируются в настройки приватности.
  readReceipts?: boolean | undefined;
  showOnlineStatus?: boolean | undefined;
}

export type UserStatus = 'online' | 'offline' | 'away';

export interface UserProfile {
  id: string;
  username: string;
  displayName?: string;
  avatar?: string;
  status: UserStatus;
  lastSeen?: string;
}

// ========== Shared role / history enums (kept in core to avoid cycles) ==========

/** User role in a group chat (from backend). */
export type UserRole = 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER';

/** Group chat history visibility for new members (from backend). */
export type HistoryAccess = 'ALL' | 'FROM_NOW' | 'NONE';

// ==================== Reaction & Attachment ====================

export interface Reaction {
  emoji: string;
  userId: string;
  count: number;
}

export interface Attachment {
  id: string;
  type: 'image' | 'video' | 'audio' | 'voice' | 'file';
  fileName: string;
  mimeType: string;
  size: number;
  contentHash: string;  // SHA-256 для дедупликации
  data?: string | undefined;        // Base64 при отправке (зашифрованные данные, расшифрованные на клиенте)
  dimensions?: { width: number; height: number } | undefined;
  duration?: number | undefined;
  wasCompressed?: boolean | undefined;
  originalSize?: number | undefined;
  /**
   * Streamed media channel (audit rec. P1-2): when the attachment was
   * too large for an inline WS frame, `data` is absent and the encrypted
   * blob lives on the server behind `mediaId`. The AES-GCM key/IV are
   * only ever present inside the Signal-encrypted message JSON — they
   * must NEVER be sent in any server-visible envelope.
   */
  mediaId?: string | undefined;
  mediaKey?: string | undefined;
  mediaIv?: string | undefined;
  /**
   * Voice waveform peaks (0..1), computed client-side at record time and
   * carried INSIDE the E2EE message content — the server never sees them.
   * Absent for old messages / failed decodes → slider fallback UI.
   */
  waveform?: number[] | undefined;
}

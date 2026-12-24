/**
 * IndexedDB record types for the message store.
 * Decomposed from lib/messages/db-core.ts (RULES.md §1.11); re-exported
 * from db-core for import compatibility.
 */

// ==================== Types ====================

// Attachment metadata stored with message (includes data for simplicity)
// TODO: Stage 5.3.4 - Store data separately in attachments store with deduplication
export interface MessageAttachment {
  id: string;
  type: 'image' | 'video' | 'audio' | 'voice' | 'file';
  fileName: string;
  size: number;
  mimeType: string;
  contentHash: string; // SHA-256 hash for deduplication
  data?: string | undefined; // Base64 data (temporary storage before deduplication)
  /**
   * Streamed media channel (audit rec. P1-2): set for attachments that
   * travelled via POST /api/media; `data` is absent for those.
   */
  mediaId?: string | undefined;
  mediaKey?: string | undefined;
  mediaIv?: string | undefined;
  /** Voice waveform peaks (0..1) — E2EE-only, absent for old messages. */
  waveform?: number[] | undefined;
}

export interface StoredMessage {
  id: string;
  chatId: string;
  senderId: string;
  senderUsername?: string | undefined;
  senderDeviceId: number;
  content: string; // Decrypted plaintext
  timestamp: number;
  createdAt: number;
  messageType: number;
  isOutgoing: boolean;
  status: 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'scheduled';
  replyTo?: string | undefined;
  replyToOriginalSenderId?: string | undefined; // Original sender ID when replying to a forwarded message
  attachments?: MessageAttachment[] | undefined;
  type?: string | undefined; // Message type (TEXT, SYSTEM, etc.)
  metadata?: Record<string, unknown> | undefined; // Metadata for system messages
  // === Command Bus fields ===
  isPinned?: boolean | undefined;     // Message is pinned in chat (default: false)
  editedAt?: number | undefined;      // Timestamp of last edit (0 if never edited)
  isEdited?: boolean | undefined;     // Convenience flag for quick edited status check
}

export interface ChatMetadata {
  chatId: string;
  lastMessageAt: number;
  lastMessageId: string;
  unreadCount: number;
  updatedAt: number;
  // === Command Bus fields ===
  isMuted: boolean;
  mutedUntil: number | null;
  isPinned: boolean;
  isArchived: boolean;
  description: string | null;
}

/**
 * MessageRecord - Stores plaintext for Sesame retry mechanism (RC-4)
 * Per Sesame §4.1, when recipient can't decrypt, sender must be able to
 * re-encrypt with fresh session using the original plaintext.
 */
export interface MessageRecord {
  id: string;                    // Composite: `${messageId}-${deviceId}`
  originalMessageId: string;     // Original message ID
  recipientId: string;           // Recipient user ID
  recipientDeviceId: number;     // Recipient device ID
  plaintext: string;             // Original plaintext content
  chatId: string;                // Chat ID for context
  createdAt: number;             // When record was created
  expiresAt: number;             // TTL expiration (MAXLATENCY ~7 days)
}

// ========== Command Bus Additional Types ==========

/**
 * MessageReactionRecord - Stores reactions to messages (E2EE)
 */
export interface MessageReactionRecord {
  id: string;              // Compound key: `${messageId}:${userId}:${emoji}`
  messageId: string;
  userId: string;
  emoji: string;
  createdAt: number;
}

/**
 * FolderRecord - User's chat folders
 */
export interface FolderRecord {
  id: string;
  userId: string;
  name: string;
  color: string | null; // HEX color, e.g., #FF5733
  order: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * StoredFolder - Subset of FolderRecord used by the settings UI
 * (FolderManagementDialog). The dialog does not know the current user's
 * id at load time, so `getAllFolders` returns all folders (a single-user
 * device only ever contains one user's folders).
 */
export interface StoredFolder {
  id: string;
  name: string;
  color?: string | null;
  order: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * ChatFolderItemRecord - Mapping between chats and folders (many-to-many)
 */
export interface ChatFolderItemRecord {
  chatId: string;
  folderId: string;
  order: number;
}

// ========== Contacts Types ==========

/**
 * ContactRecord - User's address book entry
 */
export interface ContactRecord {
  id: string;                    // userId (primary key)
  username: string;              // Original username from server
  displayName: string;           // Editable display name
  avatar?: string | undefined;               // Cached avatar URL
  /**
   * Personal avatar override (feature: custom contact avatars). Mirrors the
   * displayName semantics: `avatar` is the server-owned field synced live
   * via profile_update, while `customAvatar` is this user's own label —
   * never touched by server events, visible only on this device.
   */
  customAvatar?: string | undefined;
  addedAt: number;               // Timestamp when added to contacts
  updatedAt: number;             // Timestamp of last update
  notes?: string | undefined;                // Notes about the contact
  isFavorite: boolean;           // Favorite contact flag
}

/**
 * UserCacheRecord - Cached user information from chat participation or messaging
 */
export interface UserCacheRecord {
  id: string;                    // Composite key: `${userId}:${chatId}`
  userId: string;                // User ID
  chatId: string;                // Chat where user was encountered
  username: string;              // Username from server
  displayName?: string | undefined;          // Display name from server (if available)
  avatar?: string | undefined;               // Avatar from server
  role?: string | undefined;                  // Role in group chat (for group chats)
  joinedAt?: string | undefined;              // Date joined group (for group chats)
  lastSeen?: string | undefined;              // Last online timestamp
  cachedAt: number;              // Timestamp of caching
  source: 'chat_participant' | 'message_sender';  // Source of caching
}

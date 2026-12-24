/**
 * IndexedDB record types and command-field extensions. Decomposed from
 * types/index.ts (RULES.md §1.11).
 */

import type { Chat, Message, User, UserStatus } from './core';

// ========== Message Reaction Record (IndexedDB) ==========
export interface MessageReactionRecord {
  id: string; // compound key: `${messageId}:${userId}:${emoji}`
  messageId: string;
  userId: string;
  emoji: string;
  createdAt: number;
}

// ========== Folder Records (IndexedDB) ==========
export interface FolderRecord {
  id: string;
  userId: string;
  name: string;
  color: string | null;
  order: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChatFolderItemRecord {
  chatId: string;
  folderId: string;
  order: number;
}

// ========== Extended Chat with Command Fields ==========
export interface ChatWithCommandFields extends Omit<Chat, 'isPinned' | 'isMuted'> {
  isPinned: boolean;
  isMuted: boolean;
  mutedUntil: string | null;
  isArchived: boolean;
  description: string | null;
}

// ========== Extended Message with Command Fields ==========
export interface MessageWithCommandFields extends Omit<Message, 'isEdited'> {
  isPinned: boolean;
  editedAt: number;
}

// ==================== Test Types ====================

export interface TestChat extends Omit<Chat, 'participants'> {
  participants: TestUser[];
  messages: TestMessage[];
}

export interface TestUser extends Omit<User, 'status'> {
  status: UserStatus;
}

export interface TestMessage extends Omit<Message, 'senderId'> {
  senderId: string;
}

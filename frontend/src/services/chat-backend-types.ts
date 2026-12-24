/**
 * Backend REST response shapes for the chat service.
 * Decomposed from services/chat.ts (RULES.md §1.11).
 */

import type { ChatCreateResponse, UserSearchResult } from '@/types';

// ==================== Backend Response Types ====================

export interface BackendChatsResponse {
  success: boolean;
  data: {
    id: string;
    name?: string;
    type: string;
    avatar?: string;
    isGroup: boolean;
    description?: string | null;
    otherParticipant?: {
      userId: string;
      username: string;
      displayName?: string;
      avatar?: string;
      status?: string;
      lastSeen?: string | null;
      deviceId?: string;
      needsSession?: boolean;
    } | null;
    participants?: {
      userId: string;
      username: string;
      displayName?: string;
      avatar?: string;
      status?: string;
      lastSeen?: string | null;
      deviceId?: string;
      needsSession?: boolean;
      role?: string;
      joinedAt?: string;
    }[];
    lastMessage?: {
      id: string;
      content: string;
      textPreview?: string;
      type?: string;
      authorId: string;
      authorUsername?: string;
      createdAt: string;
    } | null;
    updatedAt: string;
    unreadCount?: number;
    // Per-user state (backend chat-queries.ts): the requesting user's
    // private mute + archive + pin flags. Previously dropped here, so they
    // reset in the UI after F5 even though the server had them.
    isMuted?: boolean;
    mutedUntil?: string | null;
    isArchived?: boolean;
    isPinned?: boolean;
    /** GV2 private groups (feature 2026-12-23): my membership status. */
    myStatus?: 'ACTIVE' | 'PENDING';
  }[];
}

export interface BackendChatCreateResponse {
  success: boolean;
  data: ChatCreateResponse;
}

export interface BackendUserSearchResponse {
  success: boolean;
  data: UserSearchResult[];
  pagination?: {
    nextCursor?: string;
    hasMore: boolean;
  };
}

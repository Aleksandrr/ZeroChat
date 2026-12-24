/**
 * REST API response shapes (devices, pagination, chat creation, user
 * search). Decomposed from types/index.ts (RULES.md §1.11).
 */

import type { Message } from './core';

export interface Device {
  id: string;
  userId: string;
  deviceId: string;
  signalDeviceId?: number;
  name: string;
  type: string;
  isActive: boolean;
  isCurrentDevice?: boolean;
  lastSeen?: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface DevicesResponse {
  devices: Device[];
  currentDeviceId: string;
}

export interface PaginatedMessagesResponse {
  messages: Message[];
  hasMore: boolean;
  nextOffset?: number;
}

export interface ChatCreateResponse {
  chatId: string;
  chatType: 'PRIVATE' | 'GROUP';
  participants: {
    userId: string;
    username: string;
    displayName?: string;
    status?: 'online' | 'offline' | 'away';
    lastSeen?: string;
    deviceId?: string;
    needsSession: boolean;
  }[];
  x3dhStatus: 'initiated' | 'completed' | 'pending';
  requiresPreKeyFetch: boolean;
}

export interface UserSearchResult {
  id: string;
  username: string;
  displayName?: string;
  avatar?: string;
  status?: 'online' | 'offline' | 'away';
  deviceId?: number;  // Signal Protocol device ID for key exchange
}

/**
 * Shared types and constants for the WS chat handler modules.
 * Extracted from useChatWebSocket.ts (RULES.md §1.11).
 */

export type { GroupMessagePayload, InternalWSChatMessage, MessageRetryPayload, SessionSyncPayload } from '@/types/chat';

export const MAX_DECRYPTION_FAILURES = 3;
export const MESSAGE_RECORD_EXPIRY_DAYS = 7;
export const SYSTEM_CHAT_STORAGE_KEY = 'system-chat';
export const SYSTEM_CHAT_ID_KEY = 'system-chat-id';

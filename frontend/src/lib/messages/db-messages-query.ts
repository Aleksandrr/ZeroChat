/**
 * Message reads: point lookups, chat history windows (paginated,
 * cursor-based, around-a-message), pinned ids and counters.
 * Extracted from db.ts (RULES.md §1.11).
 */
import type { StoredMessage } from './db-core.js';
import {
  getStore,
  MESSAGE_STORES,
  withAutoReinit,
  withTimeout,
  withWriteQueue,
} from './db-core.js';

export async function getMessage(messageId: string): Promise<StoredMessage | undefined> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGES);
    const request = store.get(messageId);
    request.onsuccess = () => resolve(request.result as StoredMessage);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get all messages for a chat
 */
export async function getChatMessages(chatId: string): Promise<StoredMessage[]> {
  return withAutoReinit(async () => {
    return new Promise<StoredMessage[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.MESSAGES);
      const index = store.index('chatId');
      const request = index.getAll(chatId);
      request.onsuccess = () => {
        const messages = request.result as StoredMessage[];
        // Sort by timestamp ascending
        messages.sort((a, b) => a.timestamp - b.timestamp);
        resolve(messages);
      };
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Get messages for a chat with pagination
 * @param chatId - Chat ID
 * @param limit - Max messages to return
 * @param beforeTimestamp - Load messages older than this timestamp (for scrolling up)
 */
export async function getChatMessagesPaginated(
  chatId: string,
  limit = 50,
  beforeTimestamp?: number
): Promise<StoredMessage[]> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGES);
    const index = store.index('chatId_timestamp');
    
    // Use IDBKeyRange for efficient querying
    const range = beforeTimestamp
      ? IDBKeyRange.bound([chatId, 0], [chatId, beforeTimestamp], false, true)
      : IDBKeyRange.bound([chatId, 0], [chatId, Date.now()]);
    
    const request = index.openCursor(range, 'prev');
    const messages: StoredMessage[] = [];
    
    request.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor && messages.length < limit) {
        messages.push(cursor.value as StoredMessage);
        cursor.continue();
      } else {
        // Reverse to get chronological order
        messages.reverse();
        resolve(messages);
      }
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get the most recent messages for a chat (from the end)
 * Used for initial load when opening a chat - shows the latest messages
 * @param chatId - Chat ID
 * @param limit - Max messages to return (default 30)
 */
export async function getRecentMessages(
  chatId: string,
  limit = 30
): Promise<StoredMessage[]> {
  console.log('[getRecentMessages] chatId:', chatId, 'limit:', limit);
  return withAutoReinit(async () => {
    return new Promise<StoredMessage[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.MESSAGES);
      const index = store.index('chatId_timestamp');
      
      console.log('[getRecentMessages] Using index:', index);
      
      // Get the latest messages first (descending order)
      // Range: from chatId + smallest timestamp to chatId + largest timestamp
      const range = IDBKeyRange.bound(
        [chatId, 0],
        [chatId, Number.MAX_SAFE_INTEGER],
        false,
        false
      );
      
      console.log('[getRecentMessages] Range:', [chatId, 0], 'to', [chatId, Number.MAX_SAFE_INTEGER]);
      
      // Open cursor in reverse to get newest first
      const request = index.openCursor(range, 'prev');
      const messages: StoredMessage[] = [];
      
      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
        console.log('[getRecentMessages] Cursor success:', cursor ? 'found' : 'none', 'messages so far:', messages.length);
        if (cursor && messages.length < limit) {
          messages.push(cursor.value as StoredMessage);
          cursor.continue();
        } else {
          // Reverse to get chronological order (oldest first)
          messages.reverse();
          console.log('[getRecentMessages] Resolving with', messages.length, 'messages');
          resolve(messages);
        }
      };
      request.onerror = (event) => {
        const idbRequest = event.target as IDBRequest;
        console.error('[getRecentMessages] Cursor error:', idbRequest.error);
        reject(idbRequest.error);
      };
    });
  });
}

/**
 * Get messages older than a given timestamp
 * Used for loading older messages when scrolling up
 * @param chatId - Chat ID
 * @param beforeTimestamp - Load messages older than this timestamp
 * @param limit - Max messages to return (default 30)
 * @param maxTimestamp - Optional hard upper bound (pagination cutoff time).
 *   Messages newer than this timestamp will be excluded even if they're older than beforeTimestamp.
 *   This prevents new incoming messages from interfering with pagination.
 */
export async function getOlderMessages(
  chatId: string,
  beforeTimestamp: number,
  limit = 30,
  maxTimestamp?: number
): Promise<StoredMessage[]> {
  return withAutoReinit(async () => {
    return new Promise<StoredMessage[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.MESSAGES);
      const index = store.index('chatId_timestamp');
      
      // Load messages older than beforeTimestamp, but not newer than maxTimestamp (if provided)
      // This isolates pagination from real-time message arrivals
      const upperBound = maxTimestamp !== undefined
        ? Math.min(beforeTimestamp, maxTimestamp)
        : beforeTimestamp;
      
      // Range: from chatId + 0 to chatId + upperBound (exclusive)
      const range = IDBKeyRange.bound(
        [chatId, 0],
        [chatId, upperBound],
        false,
        true  // upperBound exclusive
      );
      
      // Open cursor in reverse to get newest first, then limit
      const request = index.openCursor(range, 'prev');
      const messages: StoredMessage[] = [];
      
      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
        if (cursor && messages.length < limit) {
          messages.push(cursor.value as StoredMessage);
          cursor.continue();
        } else {
          // Reverse to get chronological order (oldest first)
          messages.reverse();
          resolve(messages);
        }
      };
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Get messages older than a cursor message (cursor-based pagination)
 * Uses message ID as cursor for stable pagination without duplicates/skips
 * @param chatId - Chat ID
 * @param cursorMessageId - ID of the oldest message in current page (acts as cursor)
 * @param limit - Max messages to return (default 30)
 */
export async function getOlderMessagesWithCursor(
  chatId: string,
  cursorMessageId: string,
  limit = 30
): Promise<StoredMessage[]> {
  return withAutoReinit(async () => {
    return new Promise<StoredMessage[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.MESSAGES);
      
      // 1. First get the timestamp of the cursor message
      const cursorRequest = store.get(cursorMessageId);
      
      cursorRequest.onsuccess = () => {
        if (!cursorRequest.result) {
          resolve([]);
          return;
        }
        
        const cursorTimestamp = (cursorRequest.result as StoredMessage).timestamp;
        const index = store.index('chatId_timestamp');
        
        // 2. Query: messages OLDER (smaller timestamp) than cursor
        // Use chatId_timestamp composite index
        const range = IDBKeyRange.bound(
          [chatId, 0],
          [chatId, cursorTimestamp],
          false,  // include lower bound
          true    // exclude upper bound (cursor itself)
        );
        
        const request = index.openCursor(range, 'prev');  // 'prev' = descending (newest first)
        const messages: StoredMessage[] = [];
        
        request.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor && messages.length < limit) {
            // FILTER: skip message with same ID as cursor (shouldn't happen but safety check)
            if (cursor.value.id !== cursorMessageId) {
              messages.push(cursor.value as StoredMessage);
            }
            cursor.continue();
          } else {
            // Reverse to get chronological order (oldest first)
            messages.reverse();
            resolve(messages);
          }
        };
        
        request.onerror = () => reject(request.error);
      };

      cursorRequest.onerror = () => reject(cursorRequest.error);
    });
  });
}

/**
 * Returns the ids of all pinned messages in a chat (any pagination page),
 * newest-first.
 *
 * Used by the pinned banner in ChatMessages to surface pinned messages
 * that live OUTSIDE the currently-loaded pagination window — the banner
 * must be visible even when the pinned message itself is far up in the
 * history (Telegram-style behaviour: the banner is always shown while
 * something is pinned, regardless of what page is loaded).
 */
export async function getPinnedMessageIds(chatId: string): Promise<string[]> {
  return withAutoReinit(async () => {
    return new Promise<string[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.MESSAGES);
      const index = store.index('chatId_timestamp');
      const range = IDBKeyRange.bound(
        [chatId, 0],
        [chatId, Number.MAX_SAFE_INTEGER],
        false,
        false
      );
      const request = index.openCursor(range, 'prev'); // newest first
      const ids: string[] = [];

      request.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
        if (cursor) {
          const msg = cursor.value as StoredMessage;
          if (msg.isPinned) {
            ids.push(msg.id);
          }
          cursor.continue();
        } else {
          resolve(ids);
        }
      };
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Get messages around a target message (F5).
 *
 * Used by `ChatMessages.scrollToMessage` when the user clicks a reply
 * that points to a message outside the currently-loaded page. We
 * resolve the target's timestamp via a primary-key lookup, then
 * load `pageSize` messages before and `pageSize` messages after it
 * using the `chatId_timestamp` composite index — much cheaper than
 * the naive `getAll(chatId)` approach for large chats.
 *
 * Returns an empty array if the target message does not exist or
 * belongs to a different chat.
 *
 * @param chatId Chat to scope the query to
 * @param targetMessageId ID of the message to centre the window on
 * @param pageSize Number of messages to load on each side (default 30)
 */
export async function getMessagesAround(
  chatId: string,
  targetMessageId: string,
  pageSize = 30
): Promise<StoredMessage[]> {
  return withAutoReinit(async () => {
    return new Promise<StoredMessage[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.MESSAGES);

      // 1. Resolve target message + its timestamp
      const targetReq = store.get(targetMessageId);
      targetReq.onsuccess = () => {
        const target = targetReq.result as StoredMessage | undefined;
        if (!target || target.chatId !== chatId) {
          resolve([]);
          return;
        }

        const targetTs = target.timestamp;
        const index = store.index('chatId_timestamp');

        // We need both older and newer messages. Two cursor queries
        // are simpler than a single bidirectional one and keep the
        // logic readable. Run them sequentially (IDB transactions
        // on the same store share a single tx here).
        const older: StoredMessage[] = [];
        const newer: StoredMessage[] = [];

        // 2a. Older messages (timestamp < targetTs), newest-first
        const olderRange = IDBKeyRange.bound(
          [chatId, 0],
          [chatId, targetTs],
          false,
          true // exclude target itself
        );
        const olderReq = index.openCursor(olderRange, 'prev');
        olderReq.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor && older.length < pageSize) {
            older.push(cursor.value as StoredMessage);
            cursor.continue();
          } else {
            // 2b. Newer messages (timestamp > targetTs), oldest-first
            const newerRange = IDBKeyRange.bound(
              [chatId, targetTs],
              [chatId, Number.MAX_SAFE_INTEGER],
              true, // exclude target itself
              false
            );
            const newerReq = index.openCursor(newerRange, 'next');
            newerReq.onsuccess = (ev) => {
              const cur = (ev.target as IDBRequest<IDBCursorWithValue>).result;
              if (cur && newer.length < pageSize) {
                newer.push(cur.value as StoredMessage);
                cur.continue();
              } else {
                // Combine: older (reversed → ascending) + target + newer (already ascending)
                older.reverse();
                resolve([...older, target, ...newer]);
              }
            };
            newerReq.onerror = () => reject(newerReq.error);
          }
        };
        olderReq.onerror = () => reject(olderReq.error);
      };
      targetReq.onerror = () => reject(targetReq.error);
    });
  });
}
/**
 * Update message status
 */


// ==================== Utility Operations ====================

/**
 * Clear all messages (for logout)
 * Uses write queue to prevent parallel IndexedDB writes
 */
export async function clearAllMessages(): Promise<void> {
  return withWriteQueue(async () => {
    const storeNames = Object.values(MESSAGE_STORES);
    
    for (const storeName of storeNames) {
      await withTimeout(
        new Promise<void>((resolve, reject) => {
          const store = getStore(storeName, 'readwrite');
          const request = store.clear();
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        }),
        10000,
        `clearAllMessages (${storeName}) timed out`
      );
    }
  });
}

/**
 * Get total message count
 */
export async function getMessageCount(): Promise<number> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGES);
    const request = store.count();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get message count for a chat
 */
export async function getChatMessageCount(chatId: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGES);
    const index = store.index('chatId');
    const request = index.count(chatId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get last message for each chat (for sidebar preview)
 * Returns a map of chatId -> last message
 */
export async function getLastMessagesForChats(chatIds: string[]): Promise<Map<string, StoredMessage>> {
  const result = new Map<string, StoredMessage>();
  
  if (chatIds.length === 0) {
    return result;
  }
  
  // Get all messages and find the latest for each chat
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGES);
    const request = store.getAll();
    
    request.onsuccess = () => {
      const allMessages = request.result as StoredMessage[];
      
      // Group by chatId and find latest
      const chatLatest = new Map<string, StoredMessage>();
      for (const msg of allMessages) {
        if (chatIds.includes(msg.chatId)) {
          const existing = chatLatest.get(msg.chatId);
          if (!existing || msg.timestamp > existing.timestamp) {
            chatLatest.set(msg.chatId, msg);
          }
        }
      }
      
      resolve(chatLatest);
    };
    request.onerror = () => reject(request.error);
  });
}

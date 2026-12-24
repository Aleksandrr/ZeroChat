/**
 * User cache: participants and message senders encountered per chat,
 * with TTL cleanup.
 * Extracted from db.ts (RULES.md §1.11).
 */
import type { UserCacheRecord } from './db-core.js';
import {
  getStore,
  MESSAGE_STORES,
  withAutoReinit,
  withTimeout,
  withWriteQueue,
} from './db-core.js';

// ==================== User Cache Operations ====================

/**
 * Get a cached user by userId and optional chatId
 */
export async function getUserCache(userId: string, chatId?: string): Promise<UserCacheRecord | null> {
  return withAutoReinit(async () => {
    if (chatId) {
      // Search for record with specific userId and chatId
      return new Promise<UserCacheRecord | null>((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.USER_CACHE);
        const index = store.index('userId');
        const request = index.openCursor(IDBKeyRange.only(userId));
        
        request.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor) {
            const record = cursor.value as UserCacheRecord;
            if (record.chatId === chatId) {
              resolve(record);
              return;
            }
            cursor.continue();
          } else {
            resolve(null);
          }
        };
        request.onerror = () => reject(request.error);
      });
    } else {
      // Get any cached record for this user (first match)
      return new Promise<UserCacheRecord | null>((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.USER_CACHE);
        const index = store.index('userId');
        const request = index.openCursor(IDBKeyRange.only(userId));
        
        request.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor) {
            resolve(cursor.value as UserCacheRecord);
          } else {
            resolve(null);
          }
        };
        request.onerror = () => reject(request.error);
      });
    }
  });
}

/**
 * Cache multiple chat participants at once
 */
export async function cacheChatParticipants(chatId: string, participants: {
  id: string;
  username: string;
  displayName?: string;
  avatar?: string;
  role?: string;
  joinedAt?: string;
}[]): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.USER_CACHE, 'readwrite');
        const now = Date.now();
        
        for (const p of participants) {
          const id = `${p.id}:${chatId}`;
          
          // Check if record exists and is recent (less than 7 days old)
          const existing = await new Promise<UserCacheRecord | null>((resolve, reject) => {
            const request = store.get(id);
            request.onsuccess = () => resolve(request.result as UserCacheRecord | null);
            request.onerror = () => reject(request.error);
          });
          
          const isRecent = existing && (now - existing.cachedAt < 7 * 24 * 60 * 60 * 1000);
          
          if (!existing || !isRecent) {
            // Create or update record
            const record: UserCacheRecord = {
              id,
              userId: p.id,
              chatId,
              username: p.username,
              displayName: p.displayName,
              avatar: p.avatar,
              role: p.role,
              joinedAt: p.joinedAt,
              cachedAt: now,
              source: 'chat_participant',
            };
            
            const request = store.put(record);
            await new Promise<void>((resolve, reject) => {
              request.onsuccess = () => resolve();
              request.onerror = () => reject(request.error);
            });
          }
        }
      }),
      10000,
      'cacheChatParticipants timed out'
    )
  );
}

/**
 * Cache a message sender (if not forwarded)
 */
export async function cacheMessageSender(
  senderId: string,
  senderUsername: string,
  chatId: string,
  sender?: { displayName?: string | undefined; avatar?: string | undefined } | undefined,
  metadata?: Record<string, unknown> | undefined
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        // Don't cache forwarded message senders
        if (metadata?.forwardedFrom) {
          return;
        }
        
        const store = getStore(MESSAGE_STORES.USER_CACHE, 'readwrite');
        const id = `${senderId}:${chatId}`;
        
        // Check if already exists
        const existing = await new Promise<UserCacheRecord | null>((resolve, reject) => {
          const request = store.get(id);
          request.onsuccess = () => resolve(request.result as UserCacheRecord | null);
          request.onerror = () => reject(request.error);
        });
        
        if (!existing) {
          const record: UserCacheRecord = {
            id,
            userId: senderId,
            chatId,
            username: senderUsername,
            displayName: sender?.displayName,
            avatar: sender?.avatar,
            cachedAt: Date.now(),
            source: 'message_sender',
          };
          
          const request = store.put(record);
          await new Promise<void>((resolve, reject) => {
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
          });
        }
      }),
      5000,
      'cacheMessageSender timed out'
    )
  );
}

/**
 * Get all cached participants for a chat
 */
export async function getChatParticipants(chatId: string): Promise<UserCacheRecord[]> {
  return withAutoReinit(async () => {
    return new Promise<UserCacheRecord[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.USER_CACHE);
      const index = store.index('chatId');
      const request = index.getAll(chatId);
      request.onsuccess = () => {
        const participants = request.result as UserCacheRecord[];
        // Sort: contacts first, then by cachedAt (newest first)
        // Note: We can't easily sort by contacts here without additional lookup,
        // but we can sort by cachedAt
        participants.sort((a, b) => b.cachedAt - a.cachedAt);
        resolve(participants);
      };
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Update identity fields of EVERY cached record for a user
 * (avatar system: live profile_update propagation into IndexedDB).
 * Only provided fields are overwritten; records for other users are
 * left untouched.
 */
export async function updateCachedUserFields(
  userId: string,
  fields: {
    username?: string;
    displayName?: string | null;
    avatar?: string | null;
  },
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.USER_CACHE, 'readwrite');
        const index = store.index('userId');
        const request = index.openCursor(IDBKeyRange.only(userId));

        await new Promise<void>((resolve, reject) => {
          request.onsuccess = (event) => {
            const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
            if (cursor) {
              const record = cursor.value as UserCacheRecord;
              if (fields.username !== undefined) record.username = fields.username;
              if (fields.displayName !== undefined) record.displayName = fields.displayName ?? undefined;
              if (fields.avatar !== undefined) record.avatar = fields.avatar ?? undefined;
              cursor.update(record);
              cursor.continue();
            } else {
              resolve();
            }
          };
          request.onerror = () => reject(request.error);
        });
      }),
      5000,
      'updateCachedUserFields timed out',
    ),
  );
}

/**
 * Clear user cache for a specific chat
 */
export async function clearChatCache(chatId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.USER_CACHE, 'readwrite');
        const index = store.index('chatId');
        
        const records = await new Promise<UserCacheRecord[]>((resolve, reject) => {
          const request = index.getAll(chatId);
          request.onsuccess = () => resolve(request.result as UserCacheRecord[]);
          request.onerror = () => reject(request.error);
        });
        
        for (const record of records) {
          const request = store.delete(record.id);
          await new Promise<void>((resolve, reject) => {
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
          });
        }
      }),
      10000,
      'clearChatCache timed out'
    )
  );
}

/**
 * Clear stale entries from user cache
 * @param maxAgeDays - Maximum age in days (default 7)
 */
export async function clearStaleUserCache(maxAgeDays = 7): Promise<void> {
  const cutoffTime = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.USER_CACHE, 'readwrite');
        const allRecords = await new Promise<UserCacheRecord[]>((resolve, reject) => {
          const request = store.getAll();
          request.onsuccess = () => resolve(request.result as UserCacheRecord[]);
          request.onerror = () => reject(request.error);
        });
        
        const staleIds = allRecords
          .filter(r => r.cachedAt < cutoffTime)
          .map(r => r.id);
        
        for (const id of staleIds) {
          const request = store.delete(id);
          await new Promise<void>((resolve, reject) => {
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
          });
        }
      }),
      30000,
      'clearStaleUserCache timed out'
    )
  );
}

/**
 * Clear all contacts (for logout/debug)
 */
export async function clearAllContacts(): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CONTACTS, 'readwrite');
        const request = store.clear();
        await new Promise<void>((resolve, reject) => {
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
      }),
      5000,
      'clearAllContacts timed out'
    )
  );
}

/**
 * Clear all user cache (for logout/debug)
 */
export async function clearAllUserCache(): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.USER_CACHE, 'readwrite');
        const request = store.clear();
        await new Promise<void>((resolve, reject) => {
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
      }),
      10000,
      'clearAllUserCache timed out'
    )
  );
}

/**
 * Append a local-only SYSTEM message to a chat (F8).
 *
 * Used to surface group lifecycle events ("X добавил Y", "Группа создана")
 * that the backend doesn't (yet) emit as `system.chat_created` /
 * `system.participant_joined` envelopes. Storing the message in
 * IndexedDB makes it appear in the regular message list on next
 * `useMessages` load — no separate system-message renderer needed.
 *
 * The message is marked with `messageType: 6` and `type: 'SYSTEM'`
 * so the UI can style it differently if desired (currently rendered
 * like a normal text message).
 *
 * NOTE: this is a client-side best-effort annotation. If the backend
 * later starts emitting `system.participant_joined` events we should
 * remove the local calls and rely on the server copy to avoid
 * duplicates.
 *
 * @param chatId Target chat
 * @param content Human-readable text to display
 * @param metadata Optional structured payload (e.g. { kind: 'participant_added', userId })
 * @returns The id of the created message
 */

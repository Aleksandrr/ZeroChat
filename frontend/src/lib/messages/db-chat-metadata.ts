/**
 * Chat metadata: per-chat display state (mute/pin/archive/unread
 * counters, description) and whole-store enumeration.
 * Extracted from db.ts (RULES.md §1.11).
 */
import type { ChatMetadata, StoredMessage } from './db-core.js';
import {
  getStore,
  MESSAGE_STORES,
  messagesDb,
  withAutoReinit,
  withTimeout,
  withWriteQueue,
} from './db-core.js';

// ==================== Chat Metadata Operations ====================

/**
 * Update chat metadata
 * Uses write queue to prevent parallel IndexedDB writes
 */
export async function updateChatMetadata(metadata: ChatMetadata): Promise<void> {
  console.log('[updateChatMetadata] chatId:', metadata.chatId, 'unreadCount:', metadata.unreadCount, 'updatedAt:', new Date(metadata.updatedAt).toISOString());
  // Note: This function should be called from within a withWriteQueue context (e.g., resetUnreadCount, setUnreadCount)
  // to avoid parallel writes. Do NOT add withWriteQueue here to prevent deadlock.
  return withTimeout(
    withAutoReinit(async () => {
      return new Promise<void>((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.CHAT_METADATA, 'readwrite');
        const request = store.put(metadata);
        request.onsuccess = () => {
          console.log('[updateChatMetadata] SUCCESS chatId:', metadata.chatId);
          resolve();
        };
        request.onerror = () => {
          console.error('[updateChatMetadata] ERROR chatId:', metadata.chatId, 'error:', request.error);
          reject(request.error);
        };
      });
    }),
    5000,
    'updateChatMetadata timed out'
  );
}

/**
 * Get chat metadata
 * Uses withAutoReinit to handle DB connection loss (RC-9)
 */
export async function getChatMetadata(chatId: string): Promise<ChatMetadata | undefined> {
  return withAutoReinit(async () => {
    return new Promise<ChatMetadata | undefined>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.CHAT_METADATA);
      const request = store.get(chatId);
      request.onsuccess = () => resolve(request.result as ChatMetadata | undefined);
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Get all chat metadata
 * Uses withAutoReinit to handle DB connection loss (RC-9)
 */
export async function getAllChatMetadata(): Promise<ChatMetadata[]> {
  return withAutoReinit(async () => {
    return new Promise<ChatMetadata[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.CHAT_METADATA);
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result as ChatMetadata[]);
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Get all messages from all chats (for sync purposes)
 */
export async function getAllMessages(): Promise<StoredMessage[]> {
  return withAutoReinit(async () => {
    return new Promise<StoredMessage[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.MESSAGES);
      const request = store.getAll();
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
 * Increment unread count for a chat atomically using a transaction
 * This prevents race conditions when multiple messages arrive simultaneously
 */
export async function incrementUnreadCount(chatId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        return new Promise<void>((resolve, reject) => {
          if (!messagesDb) {
            reject(new Error('Messages DB not initialized'));
            return;
          }
          
          // Use a transaction to make read-modify-write atomic
          const transaction = messagesDb.transaction(
            [MESSAGE_STORES.CHAT_METADATA],
            'readwrite'
          );
          
          const store = transaction.objectStore(MESSAGE_STORES.CHAT_METADATA);
          
          // First, get the current metadata
          const getRequest = store.get(chatId);
          
          getRequest.onsuccess = () => {
            const metadata = getRequest.result as ChatMetadata | undefined;
            
            if (metadata) {
              // Update existing metadata
              metadata.unreadCount = metadata.unreadCount + 1;
              metadata.updatedAt = Date.now();
              
              const putRequest = store.put(metadata);
              putRequest.onsuccess = () => {
                resolve();
              };
              putRequest.onerror = () => reject(putRequest.error);
            } else {
               // Create new metadata
               const newMetadata: ChatMetadata = {
                 chatId,
                 lastMessageAt: Date.now(),
                 lastMessageId: '',
                 unreadCount: 1,
                 updatedAt: Date.now(),
                 isMuted: false,
                 mutedUntil: null,
                 isPinned: false,
                 isArchived: false,
                 description: null,
               };
              
              const putRequest = store.put(newMetadata);
              putRequest.onsuccess = () => {
                resolve();
              };
              putRequest.onerror = () => reject(putRequest.error);
            }
          };
          
          getRequest.onerror = () => reject(getRequest.error);
          
          transaction.onerror = () => reject(transaction.error);
        });
      }),
      5000,
      'incrementUnreadCount timed out'
    )
  );
}

/**
 * Reset unread count for a chat
 * Uses withWriteQueue and withAutoReinit to prevent race conditions (RC-9)
 */
export async function resetUnreadCount(chatId: string): Promise<void> {
  console.log("[resetUnreadCount] START chatId:", chatId, "timestamp:", Date.now());
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        console.log("[resetUnreadCount] after withAutoReinit chatId:", chatId, "timestamp:", Date.now());
        if (!chatId || typeof chatId !== 'string') {
          console.error('[resetUnreadCount] Invalid chatId:', chatId);
          throw new Error(`Invalid chatId: ${chatId}`);
        }
        console.log("[resetUnreadCount] about to call getChatMetadata chatId:", chatId, "timestamp:", Date.now());
        const startGet = Date.now();
        const metadata = await getChatMetadata(chatId);
        console.log("[resetUnreadCount] getChatMetadata completed chatId:", chatId, "duration:", Date.now() - startGet, "ms, timestamp:", Date.now());
        if (metadata) {
          console.log("[resetUnreadCount] metadata found, setting unreadCount=0 chatId:", chatId, "oldCount:", metadata.unreadCount, "timestamp:", Date.now());
          metadata.unreadCount = 0;
          metadata.updatedAt = Date.now();
          const startUpdate = Date.now();
          await updateChatMetadata(metadata);
          console.log("[resetUnreadCount] updateChatMetadata completed chatId:", chatId, "duration:", Date.now() - startUpdate, "ms, timestamp:", Date.now());
        } else {
          console.log("[resetUnreadCount] metadata NOT FOUND chatId:", chatId, "timestamp:", Date.now());
        }
        console.log("[resetUnreadCount] END chatId:", chatId, "timestamp:", Date.now());
      }),
      20000,
      'resetUnreadCount timed out'
    )
  );
}

/**
 * Set unread count for a chat to a specific value (from backend)
 * Backend is the source of truth - this sets the exact value from backend
 */
export async function setUnreadCount(chatId: string, count: number): Promise<void> {
  console.log("[setUnreadCount] START chatId:", chatId, "count:", count, "timestamp:", Date.now());
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        console.log("[setUnreadCount] after withAutoReinit chatId:", chatId, "count:", count, "timestamp:", Date.now());
        return new Promise<void>((resolve, reject) => {
          if (!messagesDb) {
            reject(new Error('Messages DB not initialized'));
            return;
          }
          
          if (!chatId || typeof chatId !== 'string') {
            console.error('[setUnreadCount] Invalid chatId:', chatId);
            reject(new Error(`Invalid chatId: ${chatId}`));
            return;
          }
          
          const transaction = messagesDb.transaction(
            [MESSAGE_STORES.CHAT_METADATA],
            'readwrite'
          );
          
          const store = transaction.objectStore(MESSAGE_STORES.CHAT_METADATA);
          
          // First, get the current metadata
          const getRequest = store.get(chatId);
          const startGet = Date.now();
          
          getRequest.onsuccess = () => {
            console.log("[setUnreadCount] getRequest.onsuccess chatId:", chatId, "duration:", Date.now() - startGet, "ms, timestamp:", Date.now());
            const metadata = getRequest.result as ChatMetadata | undefined;
            
            if (metadata) {
              // Update existing metadata with new unreadCount from backend
              metadata.unreadCount = count;
              metadata.updatedAt = Date.now();
              
              const putRequest = store.put(metadata);
              putRequest.onsuccess = () => {
                console.log("[setUnreadCount] putRequest.onsuccess chatId:", chatId, "timestamp:", Date.now());
                resolve();
              };
              putRequest.onerror = () => {
                console.error('[setUnreadCount] putRequest.onerror chatId:', chatId, 'error:', putRequest.error);
                reject(putRequest.error);
              };
             } else {
               // Create new metadata with the count from backend
               console.log("[setUnreadCount] metadata not found, creating new chatId:", chatId, "timestamp:", Date.now());
               const newMetadata: ChatMetadata = {
                 chatId,
                 lastMessageAt: Date.now(),
                 lastMessageId: '',
                 unreadCount: count,
                 updatedAt: Date.now(),
                 isMuted: false,
                 mutedUntil: null,
                 isPinned: false,
                 isArchived: false,
                 description: null,
               };
             
               const putRequest = store.put(newMetadata);
               putRequest.onsuccess = () => {
                 console.log("[setUnreadCount] putRequest.onsuccess (new) chatId:", chatId, "timestamp:", Date.now());
                 resolve();
               };
               putRequest.onerror = () => {
                 console.error('[setUnreadCount] putRequest.onerror (new) chatId:', chatId, 'error:', putRequest.error);
                 reject(putRequest.error);
               };
             }
          };
          
          getRequest.onerror = () => {
            console.error('[setUnreadCount] getRequest.onerror chatId:', chatId, 'error:', getRequest.error);
            reject(getRequest.error);
          };
          
          transaction.onerror = () => reject(transaction.error);
        });
      }),
      20000,
      'setUnreadCount timed out'
    )
  );
}

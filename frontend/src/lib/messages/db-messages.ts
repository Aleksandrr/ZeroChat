/**
 * Message writes: store/overwrite/status/delete, Sesame MessageRecords
 * (RC-4 plaintext retention) and system messages.
 * Extracted from db.ts (RULES.md §1.11).
 */
import { uuid } from '@/lib/utils/uuid';

import type { MessageRecord,StoredMessage } from './db-core.js';
import {
  getStore,
  MESSAGE_STORES,
  messagesDb,
  withAutoReinit,
  withTimeout,
  withWriteQueue,
} from './db-core.js';
import { getMessage } from './db-messages-query.js';

// ==================== Message Operations ====================

/**
 * Store a decrypted message
 * Uses write queue to prevent parallel IndexedDB writes
 * Idempotent: skips if message with same ID already exists
 */

/**
 * Overwrite a message record unconditionally.
 *
 * `storeMessage` is INSERT-only (it skips the write when a record with the
 * same id already exists — an idempotency guard for redelivery). All
 * UPDATE flows (edit status/content/reply, pin/unpin) previously funneled
 * through storeMessage, so every update silently no-opped. This helper
 * performs a direct `put`, which overwrites.
 *
 * DEADLOCK FIX (quarantine review F1 → integration stage 0): the queued
 * read-modify-write wrappers below (pinMessage / unpinMessage /
 * updateMessageContent / updateMessageReply / updateMessageStatus) used to
 * call this public `overwriteMessage` from INSIDE their own `withWriteQueue`
 * section — a nested acquisition of a non-reentrant mutex that only the
 * outer operation could release: a guaranteed 5 s `withTimeout` rejection on
 * every pin/edit/reply/status command, after which the command_event handler
 * aborted before query invalidation and the UI went stale (the write landed
 * late, after the outer `finally` freed the queue). Internal wrappers now
 * call the queue-free `putMessageDirect`; only external callers go through
 * this queued public entry point.
 */
export async function overwriteMessage(message: StoredMessage): Promise<void> {
  return withWriteQueue(() => putMessageDirect(message));
}

/**
 * Queue-free direct `put` of a message record (deadlock fix, see
 * `overwriteMessage`). MUST only be called from code that already holds the
 * write queue (the queued wrappers below) — otherwise the write would race
 * with other queued IndexedDB transactions.
 */
export async function putMessageDirect(message: StoredMessage): Promise<void> {
  return withTimeout(
    withAutoReinit(async () => {
      await new Promise<void>((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.MESSAGES, 'readwrite');
        const putRequest = store.put(message);
        putRequest.onsuccess = () => resolve();
        putRequest.onerror = () => reject(putRequest.error);
      });
    }),
    5000,
    'putMessageDirect timed out'
  );
}

export async function storeMessage(message: StoredMessage): Promise<void> {
  console.log('[storeMessage] START:', {
    id: message.id,
    chatId: message.chatId,
    senderId: message.senderId,
    type: message.type,
    hasContent: !!message.content,
    timestamp: new Date(message.timestamp).toISOString()
  });
  
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        return new Promise<void>((resolve, reject) => {
          const store = getStore(MESSAGE_STORES.MESSAGES, 'readwrite');
          // Check if message already exists (idempotency)
          const getRequest = store.get(message.id);
          getRequest.onsuccess = () => {
            if (getRequest.result) {
              // Message already exists, skip insertion
              console.log('[storeMessage] Message already exists, skipping:', message.id);
              resolve();
              return;
            }
            // Message doesn't exist, insert it
            const putRequest = store.put(message);
            putRequest.onsuccess = () => {
              console.log('[storeMessage] SUCCESS:', message.id);
              resolve();
            };
            putRequest.onerror = () => {
              console.error('[storeMessage] ERROR:', message.id, putRequest.error);
              reject(putRequest.error);
            };
          };
          getRequest.onerror = () => {
            console.error('[storeMessage] GET ERROR:', message.id, getRequest.error);
            reject(getRequest.error);
          };
        });
      }),
      5000,
      'storeMessage timed out'
    )
  );
}

/**
 * Store multiple messages at once
 * Uses write queue to prevent parallel IndexedDB writes
 * Idempotent: skips messages that already exist
 */
export async function storeMessages(messages: StoredMessage[]): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      new Promise((resolve, reject) => {
        const transaction = messagesDb!.transaction(MESSAGE_STORES.MESSAGES, 'readwrite');
        const store = transaction.objectStore(MESSAGE_STORES.MESSAGES);
        
        let completed = 0;
        const total = messages.length;
        
        if (total === 0) {
          resolve();
          return;
        }
        
        for (const message of messages) {
          // Check if message exists before inserting (idempotency)
          const getRequest = store.get(message.id);
          getRequest.onsuccess = () => {
            if (!getRequest.result) {
              // Message doesn't exist, insert it
              const putRequest = store.put(message);
              putRequest.onsuccess = () => {
                completed++;
                if (completed === total) {
                  resolve();
                }
              };
              putRequest.onerror = () => reject(putRequest.error);
            } else {
              // Message already exists, skip
              completed++;
              if (completed === total) {
                resolve();
              }
            }
          };
          getRequest.onerror = () => reject(getRequest.error);
        }
      }),
      10000,
      'storeMessages timed out'
    )
  );
}

/**
 * Get a message by ID
 */


export async function updateMessageStatus(
  messageId: string,
  status: StoredMessage['status']
): Promise<void> {
  // Queued read-modify-write (deadlock fix, see overwriteMessage): the
  // status update must observe and overwrite the record atomically, so it
  // takes the write queue once and persists via the queue-free helper.
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const message = await getMessage(messageId);
        if (message) {
          message.status = status;
          await putMessageDirect(message);
        }
      }),
      5000,
      'updateMessageStatus timed out'
    )
  );
}

/**
 * Delete a message
 * Uses write queue to prevent parallel IndexedDB writes
 */
export async function deleteMessage(messageId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      new Promise((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.MESSAGES, 'readwrite');
        const request = store.delete(messageId);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      }),
      5000,
      'deleteMessage timed out'
    )
  );
}

/**
 * Delete all messages for a chat
 * Uses write queue to prevent parallel IndexedDB writes
 */
export async function deleteChatMessages(chatId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      new Promise((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.MESSAGES, 'readwrite');
        const index = store.index('chatId');
        const request = index.openCursor(chatId);
        
        request.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          } else {
            resolve();
          }
        };
        request.onerror = () => reject(request.error);
      }),
      10000,
      'deleteChatMessages timed out'
    )
  );
}


// ==================== MessageRecord Operations (Sesame §4.1, RC-4) ====================

/**
 * Store a MessageRecord for potential retry
 * Called when sending a message to enable re-encryption if recipient fails to decrypt
 */
export async function storeMessageRecord(record: MessageRecord): Promise<void> {
  return withAutoReinit(async () => {
    return new Promise<void>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.MESSAGE_RECORDS, 'readwrite');
      const request = store.put(record);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Get a MessageRecord by composite ID
 */
export async function getMessageRecord(id: string): Promise<MessageRecord | undefined> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGE_RECORDS);
    const request = store.get(id);
    request.onsuccess = () => resolve(request.result as MessageRecord);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get MessageRecord by original message ID and recipient device
 */
export async function getMessageRecordByOriginal(
  originalMessageId: string,
  recipientId: string,
  recipientDeviceId: number
): Promise<MessageRecord | undefined> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGE_RECORDS);
    const index = store.index('originalMessageId');
    const request = index.getAll(originalMessageId);
    
    request.onsuccess = () => {
      const records = request.result as MessageRecord[];
      const match = records.find(
        r => r.recipientId === recipientId && r.recipientDeviceId === recipientDeviceId
      );
      resolve(match);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Delete a MessageRecord
 */
export async function deleteMessageRecord(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGE_RECORDS, 'readwrite');
    const request = store.delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/**
 * Clean up expired MessageRecords
 * Should be called periodically to remove records past MAXLATENCY
 */
export async function cleanupExpiredMessageRecords(): Promise<number> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGE_RECORDS, 'readwrite');
    const index = store.index('expiresAt');
    const now = Date.now();
    const range = IDBKeyRange.upperBound(now);
    
    let deleted = 0;
    const request = index.openCursor(range);
    
    request.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        cursor.delete();
        deleted++;
        cursor.continue();
      } else {
        resolve(deleted);
      }
    };
    request.onerror = () => reject(request.error);
  });
}


export async function addSystemMessage(
  chatId: string,
  content: string,
  metadata?: Record<string, unknown>
): Promise<string> {
  const id = `sys-${uuid()}`;
  const now = Date.now();
  await storeMessage({
    id,
    chatId,
    senderId: 'system',
    senderUsername: 'System',
    senderDeviceId: 0,
    content,
    timestamp: now,
    createdAt: now,
    messageType: 6, // SYSTEM
    isOutgoing: false,
    status: 'sent',
    type: 'SYSTEM',
    metadata,
  });
  return id;
}

/**
 * Maintenance-операции IDB-кэша вложений (§1.11-сплит от attachments.ts):
 * LRU-очистка (ручной вызов), полная очистка склада девайса и батч-запись.
 *
 * «Бессрочный склад» (директива владельца 2026-09-19): авто-LRU
 * ОТКЛЮЧЕН — cleanupAttachments вызывается только вручную (API-хук);
 * поведение при заполнении — предупреждение и отказ (см.
 * lib/media/device-storage.ts), а не молчаливое выселение.
 */

import type { CleanupResult, StoredAttachment } from './attachments';
import { getDB, withAttachmentWriteQueue, withTimeout } from './attachments';
import { CLEANUP_TARGET_PERCENTAGE, DEFAULT_MAX_SIZE_BYTES } from './attachments';
import { MESSAGE_STORES } from './db';

/**
 * Полная очистка хранилища вложений девайса («бессрочный склад»
 * управляется пользователем вручную — директива владельца 2026-09-19).
 * Возвращает число удалённых записей.
 */
export async function clearAttachments(): Promise<number> {
  return withAttachmentWriteQueue(() =>
    withTimeout(
      new Promise((resolve, reject) => {
        void (async () => {
          const db = await getDB();
          const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readwrite');
          const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);
          const countRequest = store.count();
          countRequest.onsuccess = () => {
            const count = countRequest.result;
            const clearRequest = store.clear();
            clearRequest.onsuccess = () => resolve(count);
            clearRequest.onerror = () => reject(clearRequest.error);
          };
          countRequest.onerror = () => reject(countRequest.error);
        })().catch(reject);
      }),
      30000,
      'clearAttachments timed out'
    )
  );
}

/**
 * Cleanup old attachments using LRU strategy
 * Removes oldest and least-accessed items until storage is below target
 * 
 * @param maxSizeBytes - Maximum storage size (default 500 MB)
 * @returns Statistics about deleted items
 */
export async function cleanupAttachments(
  maxSizeBytes: number = DEFAULT_MAX_SIZE_BYTES
): Promise<CleanupResult> {
  return withAttachmentWriteQueue(() =>
    withTimeout(
      new Promise((resolve, reject) => {
        void (async () => {
        const db = await getDB();
        const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readwrite');
        const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);
        
        // Use timestamp index to get items sorted by last access (oldest first)
        const index = store.index('timestamp');
        const cursorRequest = index.openCursor();
        
        let currentSize = 0;
        const attachments: { hash: string; size: number; timestamp: number; accessCount: number }[] = [];

        // Collect all attachments with metadata
        cursorRequest.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor) {
            const attachment = cursor.value as StoredAttachment;
            attachments.push({
              hash: attachment.id,
              size: attachment.size,
              timestamp: attachment.timestamp,
              accessCount: attachment.accessCount,
            });
            currentSize += attachment.size;
            cursor.continue();
          } else {
            // All items collected, now decide what to delete
            const targetSize = maxSizeBytes * CLEANUP_TARGET_PERCENTAGE;
            
            if (currentSize <= targetSize) {
              // No cleanup needed
              resolve({ deleted: 0, freedBytes: 0 });
              return;
            }

            // Sort by access count (ascending), then by timestamp (oldest first)
            // This prioritizes removing rarely accessed items, then oldest
            attachments.sort((a, b) => {
              if (a.accessCount !== b.accessCount) {
                return a.accessCount - b.accessCount; // Least accessed first
              }
              return a.timestamp - b.timestamp; // Oldest first
            });

            let freedBytes = 0;
            let deleted = 0;
            const toDelete: string[] = [];

            // Delete until we're under target
            for (const item of attachments) {
              if (currentSize - freedBytes <= targetSize) {
                break;
              }
              toDelete.push(item.hash);
              freedBytes += item.size;
              deleted++;
            }

            // Perform deletions
            const deletePromises = toDelete.map(hash => 
              new Promise<void>((delResolve, delReject) => {
                const delRequest = store.delete(hash);
                delRequest.onsuccess = () => delResolve();
                delRequest.onerror = () => delReject(delRequest.error);
              })
            );

            Promise.all(deletePromises)
              .then(() => resolve({ deleted, freedBytes }))
              .catch(reject);
          }
        };

        cursorRequest.onerror = () => reject(cursorRequest.error);
      })().catch(reject);
      }),
      30000,
      'cleanupAttachments timed out'
    )
  );
}

/**
 * Pre-warm cache with multiple attachments
 * Efficiently stores multiple attachments in a single transaction
 * 
 * @param attachments - Array of {contentHash, data} to store
 */
export async function storeAttachmentsBatch(
  attachments: { contentHash: string; data: Uint8Array }[]
): Promise<void> {
  return withAttachmentWriteQueue(() =>
    withTimeout(
      new Promise((resolve, reject) => {
        void (async () => {
        const db = await getDB();
        const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readwrite');
        const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);

        let completed = 0;
        let failed = 0;

        for (const { contentHash, data } of attachments) {
          const attachment: StoredAttachment = {
            id: contentHash,
            data,
            size: data.length,
            timestamp: Date.now(),
            accessCount: 0, // Not accessed yet
            createdAt: Date.now(),
          };

          const request = store.put(attachment);
          
          request.onsuccess = () => {
            completed++;
            if (completed + failed === attachments.length) {
              if (failed > 0) {
                reject(new Error(`Batch storage failed for ${failed} items`));
              } else {
                resolve();
              }
            }
          };
          
          request.onerror = () => {
            failed++;
            if (completed + failed === attachments.length) {
              reject(new Error(`Batch storage failed for ${failed} items`));
            }
          };
        }

        // Handle empty array
        if (attachments.length === 0) {
          resolve();
        }
      })().catch(reject);
      }),
      30000,
      'storeAttachmentsBatch timed out'
    )
  );
}

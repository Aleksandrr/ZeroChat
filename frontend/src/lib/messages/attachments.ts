/**
 * Attachments Storage Service
 * Provides IndexedDB storage for decrypted attachments with deduplication
 * 
 * Stage 5.3.4: File storage with content-hash based deduplication
 * - Stores binary data indexed by SHA-256 hash
 * - LRU cleanup strategy based on timestamp and access count
 * - Default storage limit: 500 MB per device
 */

import { fileLogger } from '@/lib/utils/file-logger';

import { initMessagesDB,MESSAGE_STORES } from './db';

// ==================== Types ====================

/**
 * Stored attachment record in IndexedDB
 * Keyed by contentHash for deduplication
 */
export interface StoredAttachment {
  id: string;              // contentHash (SHA-256)
  data: Uint8Array;        // Binary attachment data
  size: number;            // Size in bytes
  timestamp: number;       // Last access time (for LRU)
  accessCount: number;     // Access frequency
  createdAt: number;       // Initial storage time
}

/**
 * Storage statistics
 */
export interface StorageInfo {
  usedBytes: number;
  itemCount: number;
}

/**
 * Cleanup result
 */
export interface CleanupResult {
  deleted: number;
  freedBytes: number;
}

// ==================== Configuration ====================

export const DEFAULT_MAX_SIZE_BYTES = 500 * 1024 * 1024; // 500 MB default
export const CLEANUP_TARGET_PERCENTAGE = 0.8; // Clean up to 80% of max when limit reached

/**
 * Device-side storage quota for the attachment cache (owner directive
 * 2026-09-19: квота хранения — только на девайсах). The server is a transit
 * relay; this IndexedDB store IS the user's media library, capped + LRU.
 */
export const ATTACHMENT_CACHE_QUOTA_BYTES = DEFAULT_MAX_SIZE_BYTES;

// ==================== Private Helpers ====================

/**
 * Get database instance
 */
export async function getDB(): Promise<IDBDatabase> {
  return initMessagesDB();
}

/**
 * Timeout wrapper for IndexedDB operations
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms = 5000,
  errorMsg = 'Attachment operation timed out'
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(errorMsg)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
}

// Write queue for attachments (separate from messages to avoid blocking)
let attachmentWriteQueue: Promise<void> = Promise.resolve();

/**
 * Execute a write operation in a queue to prevent parallel IndexedDB writes
 */
export async function withAttachmentWriteQueue<T>(operation: () => Promise<T>): Promise<T> {
  const currentQueue = attachmentWriteQueue;
  let releaseQueue: () => void;

  const queuePromise = new Promise<void>(resolve => {
    releaseQueue = resolve;
  });

  attachmentWriteQueue = queuePromise;

  try {
    await currentQueue;
    return await operation();
  } finally {
    releaseQueue!();
  }
}

// ==================== Public API ====================

/**
 * Store decrypted attachment in IndexedDB (deduplicated by hash)
 * 
 * @param contentHash - SHA-256 hash of the content (used as primary key)
 * @param data - Binary attachment data
 * @returns Promise that resolves when storage is complete
 */
export async function storeAttachment(
  contentHash: string,
  data: Uint8Array
): Promise<void> {
  return withAttachmentWriteQueue(() =>
    withTimeout(
      new Promise((resolve, reject) => {
        void (async () => {
        const db = await getDB();
        const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readwrite');
        const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);

        // Check if attachment already exists (idempotent)
        const getRequest = store.get(contentHash);
        
        getRequest.onsuccess = () => {
          if (getRequest.result) {
            // Attachment already exists, update access timestamp
            const existing = getRequest.result as StoredAttachment;
            fileLogger.logDeduplicationHit(contentHash, existing.size);
            
            const updated: StoredAttachment = {
              ...existing,
              timestamp: Date.now(),
              accessCount: existing.accessCount + 1,
            };
            
            const putRequest = store.put(updated);
            putRequest.onsuccess = () => {
              fileLogger.logStorageSave(contentHash, data.length, true);
              resolve();
            };
            putRequest.onerror = () => reject(putRequest.error);
          } else {
            // Store new attachment
            const attachment: StoredAttachment = {
              id: contentHash,
              data,
              size: data.length,
              timestamp: Date.now(),
              accessCount: 1,
              createdAt: Date.now(),
            };
            
            const putRequest = store.put(attachment);
            putRequest.onsuccess = () => {
              fileLogger.logStorageSave(contentHash, data.length, false);
              resolve();
            };
            putRequest.onerror = () => reject(putRequest.error);
          }
        };
        
        getRequest.onerror = () => reject(getRequest.error);
      })().catch(reject);
      }),
      10000,
      'storeAttachment timed out'
    )
  );
}

/**
 * Retrieve attachment from IndexedDB
 * Updates access timestamp and count on successful retrieval
 * 
 * @param contentHash - SHA-256 hash of the content
 * @returns Binary data or null if not found
 */
export async function getAttachment(
  contentHash: string
): Promise<Uint8Array | null> {
  return withTimeout(
    new Promise((resolve, reject) => {
      void (async () => {
      const db = await getDB();
      const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readwrite');
      const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);

      const request = store.get(contentHash);
      
      request.onsuccess = () => {
        if (!request.result) {
          fileLogger.logCacheMiss(contentHash);
          resolve(null);
          return;
        }

        const attachment = request.result as StoredAttachment;
        fileLogger.logStorageLoad(contentHash, attachment.data.length);
        
        // Update access metadata (async, don't block return)
        const updated: StoredAttachment = {
          ...attachment,
          timestamp: Date.now(),
          accessCount: attachment.accessCount + 1,
        };
        store.put(updated);
        
        resolve(attachment.data);
      };
      
      request.onerror = () => reject(request.error);
    })().catch(reject);
    }),
    5000,
    'getAttachment timed out'
  );
}

/**
 * Check if attachment exists (for deduplication)
 * Does not update access metadata
 * 
 * @param contentHash - SHA-256 hash of the content
 * @returns True if attachment exists in storage
 */
export async function hasAttachment(contentHash: string): Promise<boolean> {
  return withTimeout(
    new Promise((resolve, reject) => {
      void (async () => {
      const db = await getDB();
      const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readonly');
      const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);

      const request = store.get(contentHash);
      
      request.onsuccess = () => {
        const exists = !!request.result;
        if (exists) {
          fileLogger.logCacheHit(contentHash, 0); // Size unknown at this point
        } else {
          fileLogger.logCacheMiss(contentHash);
        }
        resolve(exists);
      };
      
      request.onerror = () => reject(request.error);
    })().catch(reject);
    }),
    3000,
    'hasAttachment timed out'
  );
}

/**
 * Delete attachment from IndexedDB
 * Should be called when reference count reaches 0
 * 
 * @param contentHash - SHA-256 hash of the content
 */
export async function deleteAttachment(contentHash: string): Promise<void> {
  return withAttachmentWriteQueue(() =>
    withTimeout(
      new Promise((resolve, reject) => {
        void (async () => {
        const db = await getDB();
        const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readwrite');
        const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);

        const request = store.delete(contentHash);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      })().catch(reject);
      }),
      5000,
      'deleteAttachment timed out'
    )
  );
}

/**
 * Get storage statistics
 * 
 * @returns Total used bytes and item count
 */
export async function getStorageInfo(): Promise<StorageInfo> {
  return withTimeout(
    new Promise((resolve, reject) => {
      void (async () => {
      const db = await getDB();
      const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readonly');
      const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);

      const cursorRequest = store.openCursor();
      let usedBytes = 0;
      let itemCount = 0;

      cursorRequest.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
        if (cursor) {
          const attachment = cursor.value as StoredAttachment;
          usedBytes += attachment.size;
          itemCount++;
          cursor.continue();
        } else {
          resolve({ usedBytes, itemCount });
        }
      };

      cursorRequest.onerror = () => reject(cursorRequest.error);
    })().catch(reject);
    }),
    10000,
    'getStorageInfo timed out'
  );
}

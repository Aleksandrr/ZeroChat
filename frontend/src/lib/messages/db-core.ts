/**
 * IndexedDB Storage for Decrypted Messages
 * Persists plaintext messages locally for offline access
 */


// Database configuration
const MESSAGES_DB_NAME = 'ZeroChatMessagesDB';
const MESSAGES_DB_VERSION = 5; // Bumped for contacts and user_cache stores

// Store names
export const MESSAGE_STORES = {
  MESSAGES: 'messages',
  CHAT_METADATA: 'chatMetadata',
  MESSAGE_RECORDS: 'messageRecords', // For Sesame retry (RC-4)
  ATTACHMENTS: 'attachments', // For file deduplication (Stage 5.3.4)
  MESSAGE_REACTIONS: 'messageReactions', // For message reactions (Command Bus)
  FOLDERS: 'folders', // For chat folders (Command Bus)
  CHAT_FOLDER_ITEMS: 'chatFolderItems', // For chat-folder mapping (Command Bus)
  CONTACTS: 'contacts', // For user address book
  USER_CACHE: 'userCache', // For cached users (chat participants, message senders)
} as const;

// Database instance
export let messagesDb: IDBDatabase | null = null;

// RC-8 fix: Mutex to prevent parallel DB initialization
let messagesDbInitPromise: Promise<IDBDatabase> | null = null;

// Write queue mutex to prevent parallel write operations
// IndexedDB transactions can conflict when multiple writes happen simultaneously
let writeQueue: Promise<void> = Promise.resolve();

/**
 * Execute a write operation in a queue to prevent parallel IndexedDB writes
 * This prevents TransactionInactiveError and AbortError when multiple
 * write operations are triggered simultaneously
 */
export async function withWriteQueue<T>(operation: () => Promise<T>): Promise<T> {
  const currentQueue = writeQueue;
  let releaseQueue: () => void;
  
  const queuePromise = new Promise<void>(resolve => {
    releaseQueue = resolve;
  });
  
  writeQueue = queuePromise;
  
  try {
    // Wait for previous operations to complete
    await currentQueue;
    // Execute the operation
    return await operation();
  } finally {
    // Release the queue for next operation
    releaseQueue!();
  }
}

// Separate write queue for attachments to avoid blocking message operations
let attachmentWriteQueue: Promise<void> = Promise.resolve();

/**
 * Execute an attachment write operation in a separate queue
 * Attachments have their own queue to avoid blocking message operations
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

/**
 * Timeout wrapper for IndexedDB operations
 * Prevents hanging if operation never completes
 */
export async function withTimeout<T>(
  promise: Promise<T>, 
  ms = 5000, 
  errorMsg = 'IndexedDB operation timed out'
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(errorMsg)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
}

export type * from './db-types.js';

// ==================== Database Initialization ====================

/**
 * Initialize Messages IndexedDB
 * 
 * RC-8 fix: Uses promise-based mutex to prevent parallel initialization.
 * If two calls happen simultaneously, both will wait for the same connection.
 */
export async function initMessagesDB(): Promise<IDBDatabase> {
  // Check if we have a valid, open database connection
  if (messagesDb && messagesDb.version !== 0) {
    try {
      const transaction = messagesDb.transaction(MESSAGE_STORES.MESSAGES, 'readonly');
      transaction.commit?.();
      return messagesDb;
    } catch {
      messagesDb = null;
    }
  }
  
  // RC-8 fix: If already initializing, wait for the existing promise
  if (messagesDbInitPromise) {
    return messagesDbInitPromise;
  }
  
  messagesDbInitPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(MESSAGES_DB_NAME, MESSAGES_DB_VERSION);

    request.onerror = () => {
      messagesDbInitPromise = null;
      reject(request.error);
    };

    ;(request as IDBRequest & { onabort?: () => void }).onabort = () => {
      messagesDbInitPromise = null;
      reject(new DOMException('Database upgrade aborted', 'AbortError'));
    };

    request.onsuccess = () => {
      messagesDb = request.result;
      
      // RC-9 fix: Reset init promise
      messagesDbInitPromise = null;
      resolve(messagesDb);
    };

    request.onupgradeneeded = (event) => {
      try {
        const database = (event.target as IDBOpenDBRequest).result;
        const transaction = (event.target as IDBOpenDBRequest).transaction; // Upgrade transaction
        const oldVersion = event.oldVersion;

        // Messages store
        if (!database.objectStoreNames.contains(MESSAGE_STORES.MESSAGES)) {
          const messagesStore = database.createObjectStore(MESSAGE_STORES.MESSAGES, { keyPath: 'id' });
          messagesStore.createIndex('chatId', 'chatId', { unique: false });
          messagesStore.createIndex('timestamp', 'timestamp', { unique: false });
          messagesStore.createIndex('senderId', 'senderId', { unique: false });
          messagesStore.createIndex('chatId_timestamp', ['chatId', 'timestamp'], { unique: false });
        }

        // Chat metadata store
        if (!database.objectStoreNames.contains(MESSAGE_STORES.CHAT_METADATA)) {
          database.createObjectStore(MESSAGE_STORES.CHAT_METADATA, { keyPath: 'chatId' });
        }

        // MessageRecord store for Sesame retry (RC-4)
        if (!database.objectStoreNames.contains(MESSAGE_STORES.MESSAGE_RECORDS)) {
          const recordsStore = database.createObjectStore(MESSAGE_STORES.MESSAGE_RECORDS, { keyPath: 'id' });
          recordsStore.createIndex('originalMessageId', 'originalMessageId', { unique: false });
          recordsStore.createIndex('recipientId', 'recipientId', { unique: false });
          recordsStore.createIndex('expiresAt', 'expiresAt', { unique: false });
        }

        // Attachments store for file deduplication (Stage 5.3.4)
        if (!database.objectStoreNames.contains(MESSAGE_STORES.ATTACHMENTS)) {
          const attachmentsStore = database.createObjectStore(MESSAGE_STORES.ATTACHMENTS, { keyPath: 'id' });
          attachmentsStore.createIndex('timestamp', 'timestamp', { unique: false });
          attachmentsStore.createIndex('size', 'size', { unique: false });
          attachmentsStore.createIndex('timestamp_size', ['timestamp', 'size'], { unique: false });
        }

        // MessageReactions store for Command Bus (message reactions)
        if (!database.objectStoreNames.contains(MESSAGE_STORES.MESSAGE_REACTIONS)) {
          const reactionsStore = database.createObjectStore(MESSAGE_STORES.MESSAGE_REACTIONS, { keyPath: 'id' });
          reactionsStore.createIndex('messageId', 'messageId', { unique: false });
          reactionsStore.createIndex('userId', 'userId', { unique: false });
        }

        // Folders store for Command Bus (chat folders)
        if (!database.objectStoreNames.contains(MESSAGE_STORES.FOLDERS)) {
          const foldersStore = database.createObjectStore(MESSAGE_STORES.FOLDERS, { keyPath: 'id' });
          foldersStore.createIndex('userId', 'userId', { unique: false });
          foldersStore.createIndex('order', 'order', { unique: false });
        }

        // ChatFolderItems store for Command Bus (chat-folder mapping)
        if (!database.objectStoreNames.contains(MESSAGE_STORES.CHAT_FOLDER_ITEMS)) {
          const itemsStore = database.createObjectStore(MESSAGE_STORES.CHAT_FOLDER_ITEMS, { keyPath: ['chatId', 'folderId'] });
          itemsStore.createIndex('folderId', 'folderId', { unique: false });
        }

        // ========== Migration: Version 4 -> 5 (Contacts and User Cache) ==========
        if (oldVersion < 5) {
          // Contacts store for address book
          if (!database.objectStoreNames.contains(MESSAGE_STORES.CONTACTS)) {
            const contactsStore = database.createObjectStore(MESSAGE_STORES.CONTACTS, { keyPath: 'id' });
            contactsStore.createIndex('username', 'username', { unique: false });
            contactsStore.createIndex('displayName', 'displayName', { unique: false });
            contactsStore.createIndex('isFavorite', 'isFavorite', { unique: false });
          }

          // UserCache store for cached users
          if (!database.objectStoreNames.contains(MESSAGE_STORES.USER_CACHE)) {
            const userCacheStore = database.createObjectStore(MESSAGE_STORES.USER_CACHE, { keyPath: 'id' });
            userCacheStore.createIndex('userId', 'userId', { unique: false });
            userCacheStore.createIndex('chatId', 'chatId', { unique: false });
            userCacheStore.createIndex('cachedAt', 'cachedAt', { unique: false });
          }
        }

        // ========== Migration: Version 3 -> 4 (Command Bus fields) ==========
        if (oldVersion < 4) {
          // Migrate Messages: add isPinned and editedAt fields
          if (database.objectStoreNames.contains(MESSAGE_STORES.MESSAGES)) {
            // FIX: Use the upgrade transaction from the event, not a new transaction.
            // The onupgradeneeded event provides a transaction in event.target.transaction.
            const messagesStore = transaction!.objectStore(MESSAGE_STORES.MESSAGES);
            const cursor = messagesStore.openCursor();
            cursor.onsuccess = (event) => {
              const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
              if (cursor) {
                const message = cursor.value;
                if (message.isPinned === undefined) message.isPinned = false;
                if (message.editedAt === undefined) message.editedAt = 0;
                cursor.update(message);
                cursor.continue();
              }
            };
            cursor.onerror = (event) => {
              console.warn('[db.ts] Message migration cursor error:', (event.target as IDBRequest).error);
            };
          }

          // Migrate ChatMetadata: add command bus fields
          if (database.objectStoreNames.contains(MESSAGE_STORES.CHAT_METADATA)) {
            // FIX: Use the upgrade transaction from the event
            const chatStore = transaction!.objectStore(MESSAGE_STORES.CHAT_METADATA);
            const cursor = chatStore.openCursor();
            cursor.onsuccess = (event) => {
              const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
              if (cursor) {
                const chat = cursor.value;
                if (chat.isMuted === undefined) chat.isMuted = false;
                if (chat.mutedUntil === undefined) chat.mutedUntil = null;
                if (chat.isPinned === undefined) chat.isPinned = false;
                if (chat.isArchived === undefined) chat.isArchived = false;
                if (chat.description === undefined) chat.description = null;
                cursor.update(chat);
                cursor.continue();
              }
            };
            cursor.onerror = (event) => {
              console.warn('[db.ts] ChatMetadata migration cursor error:', (event.target as IDBRequest).error);
            };
          }
        }
      } catch (error) {
        console.error('[db.ts] Error during database upgrade:', error);
        reject(error);
      }
    };
  });
  
  return messagesDbInitPromise;
}

// ==================== Helper Functions ====================

/**
 * Wrapper that auto-reinitializes DB if connection is lost
 * RC-9 fix: Ensures DB is ready before operation to prevent race conditions
 * in React StrictMode where remount can close the connection between initialization
 * and actual query execution.
 */
export async function withAutoReinit<T>(operation: () => Promise<T>): Promise<T> {
  // RC-9 fix: Ensure DB is initialized before attempting operation
  // This prevents "DB not initialized" errors when React StrictMode remounts
  // components before the first initialization promise completes
  await ensureMessagesDBReady();
  
  try {
    return await operation();
  } catch (error) {
    // Check if error is due to closing/closed connection
    if (error instanceof Error && error.name === 'InvalidStateError' &&
        (error.message?.includes('closing') || error.message?.includes('closed'))) {
      messagesDb = null;
      await initMessagesDB();
      // Retry operation once after reinit
      return operation();
    }
    throw error;
  }
}

export function getStore(storeName: string, mode: IDBTransactionMode = 'readonly'): IDBObjectStore {
  if (!messagesDb) {
    throw new Error('Messages DB not initialized. Call initMessagesDB() first.');
  }
  
  try {
    const transaction = messagesDb.transaction(storeName, mode);
    return transaction.objectStore(storeName);
  } catch (error) {
    // Check if error is due to closing connection
    if (error instanceof Error && error.name === 'InvalidStateError' && error.message?.includes('closing')) {
      messagesDb = null;
    }
    throw error;
  }
}

/**
 * Ensure database is ready, reinitialize if needed
 * Call this before critical operations
 */
export async function ensureMessagesDBReady(): Promise<IDBDatabase> {
  try {
    // Try a test transaction
    if (messagesDb) {
      const transaction = messagesDb.transaction(MESSAGE_STORES.MESSAGES, 'readonly');
      transaction.commit?.();
      return messagesDb;
    }
  } catch {
    messagesDb = null;
  }
  
  // Reinitialize
  return initMessagesDB();
}

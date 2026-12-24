/**
 * User folders and chat-folder membership records.
 * Extracted from db.ts (RULES.md §1.11).
 */
import type { ChatFolderItemRecord,FolderRecord, StoredFolder } from './db-core.js';
import {
  getStore,
  initMessagesDB,
  MESSAGE_STORES,
  withAutoReinit,
  withTimeout,
  withWriteQueue,
} from './db-core.js';

// ==================== Folder Operations ====================

/**
 * Store a folder (create or update)
 */
export async function storeFolder(folder: FolderRecord): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.FOLDERS, 'readwrite');
        const request = store.put(folder);
        request.onsuccess = () => undefined;
        request.onerror = () => { throw request.error; };
      }),
      5000,
      'storeFolder timed out'
    )
  );
}

/**
 * Get a folder by ID
 */
export async function getFolder(folderId: string): Promise<FolderRecord | undefined> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.FOLDERS);
    const request = store.get(folderId);
    request.onsuccess = () => resolve(request.result as FolderRecord | undefined);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get all folders for a user
 */
export async function getFoldersByUserId(userId: string): Promise<FolderRecord[]> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.FOLDERS);
    const index = store.index('userId');
    const request = index.getAll(userId);
    request.onsuccess = () => resolve(request.result as FolderRecord[]);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Delete a folder
 * Also removes all chat-folder mappings for this folder
 */
export async function deleteFolder(folderId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        // Delete folder
        const folderStore = getStore(MESSAGE_STORES.FOLDERS, 'readwrite');
        const folderRequest = folderStore.delete(folderId);
        folderRequest.onsuccess = () => undefined;
        folderRequest.onerror = () => { throw folderRequest.error; };

        // Delete all chat-folder mappings for this folder
        const itemsStore = getStore(MESSAGE_STORES.CHAT_FOLDER_ITEMS, 'readwrite');
        const index = itemsStore.index('folderId');
        const range = IDBKeyRange.only(folderId);
        const cursorRequest = index.openCursor(range);

        await new Promise<void>((resolve, reject) => {
          cursorRequest.onsuccess = (event) => {
            const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
            if (cursor) {
              cursor.delete();
              cursor.continue();
            } else {
              resolve();
            }
          };
          cursorRequest.onerror = () => reject(cursorRequest.error);
        });
      }),
      10000,
      'deleteFolder timed out'
    )
  );
}

/**
 * Add a chat to a folder
 */
export async function addChatToFolder(chatId: string, folderId: string, order = 0): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CHAT_FOLDER_ITEMS, 'readwrite');
        const request = store.put({
          chatId,
          folderId,
          order,
        });
        request.onsuccess = () => undefined;
        request.onerror = () => { throw request.error; };
      }),
      5000,
      'addChatToFolder timed out'
    )
  );
}

/**
 * Remove a chat from a folder
 */
export async function removeChatFromFolder(chatId: string, folderId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CHAT_FOLDER_ITEMS, 'readwrite');
        const request = store.delete([chatId, folderId]);
        request.onsuccess = () => undefined;
        request.onerror = () => { throw request.error; };
      }),
      5000,
      'removeChatFromFolder timed out'
    )
  );
}

/**
 * Get all folders for a chat
 */
export async function getChatFolders(chatId: string): Promise<ChatFolderItemRecord[]> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.CHAT_FOLDER_ITEMS);
    const index = store.index('folderId');
    const request = index.getAll(chatId);
    request.onsuccess = () => resolve(request.result as ChatFolderItemRecord[]);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Returns every chat-folder membership record.
 *
 * Used by the chat list pipeline (chatListCoordinator) to hydrate
 * `Chat.folderId` after a page reload: folder membership is per-user
 * client-side state that the server's /chats response does not carry,
 * so without this hydration the sidebar folder filter would show an
 * empty list after F5.
 */
export async function getAllChatFolderItems(): Promise<ChatFolderItemRecord[]> {
  return withAutoReinit(async () => {
    return new Promise<ChatFolderItemRecord[]>((resolve, reject) => {
      const store = getStore(MESSAGE_STORES.CHAT_FOLDER_ITEMS);
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result as ChatFolderItemRecord[]);
      request.onerror = () => reject(request.error);
    });
  });
}

/**
 * Reorder chats within a folder
 * Updates the order field for multiple chat-folder mappings
 */
export async function reorderFolder(
  folderId: string,
  chatOrders: { chatId: string; order: number }[]
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CHAT_FOLDER_ITEMS, 'readwrite');

        for (const { chatId, order } of chatOrders) {
          // First check if the mapping exists
          const getRequest = store.get([chatId, folderId]);
          const exists = await new Promise<boolean>((resolve, reject) => {
            getRequest.onsuccess = () => resolve(!!getRequest.result);
            getRequest.onerror = () => reject(getRequest.error);
          });

          if (!exists) {
            // If mapping doesn't exist, create it
            const putRequest = store.put({ chatId, folderId, order });
            putRequest.onsuccess = () => undefined;
            putRequest.onerror = () => { throw putRequest.error; };
          } else {
            // Update existing mapping
            const updateRequest = store.put({ chatId, folderId, order });
            updateRequest.onsuccess = () => undefined;
            updateRequest.onerror = () => { throw updateRequest.error; };
          }
        }
      }),
      10000,
      'reorderFolder timed out'
    )
  );
}

/**
 * Clear all folders (for logout/debug)
 */
export async function clearAllFolders(): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      new Promise<void>((resolve, reject) => {
        const storeNames = [MESSAGE_STORES.FOLDERS, MESSAGE_STORES.CHAT_FOLDER_ITEMS];
        let completed = 0;

        for (const storeName of storeNames) {
          const store = getStore(storeName, 'readwrite');
          const request = store.clear();
          request.onsuccess = () => {
            completed++;
            if (completed === storeNames.length) {
              resolve();
            }
          };
          request.onerror = () => reject(request.error);
        }
      }),
      10000,
      'clearAllFolders timed out'
    )
  );
}

/**
 * Get ALL folders stored on this device, sorted by `order` ascending.
 *
 * Unlike `getFoldersByUserId(userId)`, this does not require a userId —
 * it is intended for UI surfaces (e.g. FolderManagementDialog) that
 * load folders at dialog-open time without having to plumb the user id
 * through. On a single-user device the two functions return the same set.
 */
export async function getAllFolders(): Promise<StoredFolder[]> {
  const db = await initMessagesDB();
  const tx = db.transaction(MESSAGE_STORES.FOLDERS, 'readonly');
  const store = tx.objectStore(MESSAGE_STORES.FOLDERS);
  const all = await new Promise<StoredFolder[]>((resolve, reject) => {
    const request = store.getAll();
    request.onsuccess = () => resolve((request.result as StoredFolder[]) ?? []);
    request.onerror = () => reject(request.error);
  });
  // Wait for the transaction to complete before returning. `tx.done` is a
  // Promise available on modern browsers; fall back to event listeners for
  // older/TypeScript DOM lib versions that don't expose it.
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return all.sort((a, b) => a.order - b.order);
}

/**
 * Save (create or update) a folder. Wraps the existing `storeFolder` with a
 * UI-friendly signature accepting the StoredFolder shape.
 */
export async function saveFolder(folder: StoredFolder): Promise<void> {
  const record: FolderRecord = {
    id: folder.id,
    userId: '', // Filled by the server / useChatWebSocket on folder.create
    name: folder.name,
    color: folder.color ?? null,
    order: folder.order,
    createdAt: folder.createdAt,
    updatedAt: folder.updatedAt,
  };
  await storeFolder(record);
}

/**
 * Delete a folder from IndexedDB (UI-friendly alias for `deleteFolder`).
 * Also cascades to chat-folder mappings for the deleted folder.
 */
export async function deleteFolderFromDb(folderId: string): Promise<void> {
  await deleteFolder(folderId);
}

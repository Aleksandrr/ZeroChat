/**
 * Command-bus persistence: pin/unpin, reactions, per-chat state
 * updates (mute/archive/pin/description), message content/reply
 * edits and chat teardown helpers.
 * Extracted from db.ts (RULES.md §1.11).
 */
import { getChatMetadata, updateChatMetadata } from './db-chat-metadata.js';
import type { MessageReactionRecord,StoredMessage } from './db-core.js';
import {
  getStore,
  initMessagesDB,
  MESSAGE_STORES,
  withAttachmentWriteQueue,
  withAutoReinit,
  withTimeout,
  withWriteQueue,
} from './db-core.js';
import { deleteMessage,putMessageDirect } from './db-messages.js';
import { getMessage } from './db-messages-query.js';

// ==================== Command Bus Operations ====================

/**
 * Pin a message
 * Updates isPinned flag and stores pinTimestamp in metadata
 */
export async function pinMessage(messageId: string, pinTimestamp: number): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const message = await getMessage(messageId);
        if (!message) {
          throw new Error(`Message ${messageId} not found`);
        }
        
        message.isPinned = true;
        const metadata = message.metadata || {};
        metadata.pinnedAt = pinTimestamp;
        message.metadata = metadata;

        // Deadlock fix: queue-free persist inside the already-held queue.
        await putMessageDirect(message);
      }),
      5000,
      'pinMessage timed out'
    )
  );
}

/**
 * Unpin a message
 */
export async function unpinMessage(messageId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const message = await getMessage(messageId);
        if (!message) {
          throw new Error(`Message ${messageId} not found`);
        }
        
        message.isPinned = false;
        const metadata = message.metadata || {};
        delete metadata.pinnedAt;
        message.metadata = metadata;

        // Deadlock fix: queue-free persist inside the already-held queue.
        await putMessageDirect(message);
      }),
      5000,
      'unpinMessage timed out'
    )
  );
}

/**
 * Delete a message (soft delete - mark as deleted, keep in DB for sync)
 * For command_event handling - removes from local view but keeps for sync
 */
export async function deleteMessageFromDB(messageId: string): Promise<void> {
  // For now, hard delete from IndexedDB
  // In future, might want soft delete with metadata.deleted = true
  return deleteMessage(messageId);
}

/**
 * Add a reaction to a message
 * Stores in MESSAGE_REACTIONS store
 */
export async function addMessageReaction(
  messageId: string,
  userId: string,
  emoji: string
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      new Promise<void>((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.MESSAGE_REACTIONS, 'readwrite');
        const id = `${messageId}:${userId}:${emoji}`;
        const request = store.put({
          id,
          messageId,
          userId,
          emoji,
          createdAt: Date.now(),
        });
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      }),
      5000,
      'addMessageReaction timed out'
    )
  );
}

/**
 * Remove a reaction from a message
 */
export async function removeMessageReaction(
  messageId: string,
  userId: string,
  emoji: string
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      new Promise<void>((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.MESSAGE_REACTIONS, 'readwrite');
        const id = `${messageId}:${userId}:${emoji}`;
        const request = store.delete(id);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      }),
      5000,
      'removeMessageReaction timed out'
    )
  );
}

/**
 * Get reactions for a message
 */
export async function getMessageReactions(messageId: string): Promise<MessageReactionRecord[]> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGE_REACTIONS);
    const index = store.index('messageId');
    const request = index.getAll(messageId);
    request.onsuccess = () => resolve(request.result as MessageReactionRecord[]);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Update chat mute status (feature: notifications/mutes — local mirror of
 * the server-side per-user mute so the notification service on THIS device
 * respects it without a full reload; the server stays the source of truth).
 */
export async function updateChatMuteStatus(
  chatId: string,
  mutedUntil: number | null
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const metadata = await getChatMetadata(chatId);
        if (!metadata) {
          throw new Error(`Chat ${chatId} metadata not found`);
        }
        
        metadata.isMuted = mutedUntil !== null;
        metadata.mutedUntil = mutedUntil;
        metadata.updatedAt = Date.now();
        
        await updateChatMetadata(metadata);
      }),
      5000,
      'updateChatMuteStatus timed out'
    )
  );
}

/**
 * Update chat archive status
 */
export async function updateChatArchiveStatus(
  chatId: string,
  isArchived: boolean
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const metadata = await getChatMetadata(chatId);
        if (!metadata) {
          throw new Error(`Chat ${chatId} metadata not found`);
        }
        
        metadata.isArchived = isArchived;
        metadata.updatedAt = Date.now();
        
        await updateChatMetadata(metadata);
      }),
      5000,
      'updateChatArchiveStatus timed out'
    )
  );
}

/**
 * Update chat pin status
 */
export async function updateChatPinStatus(
  chatId: string,
  isPinned: boolean
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const metadata = await getChatMetadata(chatId);
        if (!metadata) {
          throw new Error(`Chat ${chatId} metadata not found`);
        }
        
        metadata.isPinned = isPinned;
        metadata.updatedAt = Date.now();
        
        await updateChatMetadata(metadata);
      }),
      5000,
      'updateChatPinStatus timed out'
    )
  );
}

/**
 * Update chat description
 */
export async function updateChatDescription(
  chatId: string,
  description: string | null
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const metadata = await getChatMetadata(chatId);
        if (!metadata) {
          throw new Error(`Chat ${chatId} metadata not found`);
        }
        
        metadata.description = description;
        metadata.updatedAt = Date.now();
        
        await updateChatMetadata(metadata);
      }),
      5000,
      'updateChatDescription timed out'
    )
  );
}

/**
 * Update message content (for message.edit command)
 */
export async function updateMessageContent(
  messageId: string,
  content: string,
  editedAt: number
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const message = await getMessage(messageId);
        if (!message) {
          throw new Error(`Message ${messageId} not found`);
        }

        message.content = content;
        message.editedAt = editedAt;
        message.isEdited = true;

        // FIX 1: `storeMessage` is insert-only (idempotency guard skips
        // existing ids), which silently discarded every edit. Overwrite.
        // FIX 2 (deadlock): persist queue-free — this wrapper already holds
        // the write queue (see overwriteMessage).
        await putMessageDirect(message);
      }),
      5000,
      'updateMessageContent timed out'
    )
  );
}

// updateMessageReply (для команды message.reply) удалена (директива
// «вычищаем лишнее api», #63): реплаи ездят в payload сообщений,
// команда не отправлялась ни одним клиентом.

/**
 * Delete chat metadata (for chat.delete command)
 */
export async function deleteChatMetadata(chatId: string): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.CHAT_METADATA, 'readwrite');
        const request = store.delete(chatId);
        request.onsuccess = () => undefined;
        request.onerror = () => { throw request.error; };
      }),
      5000,
      'deleteChatMetadata timed out'
    )
  );
}

/**
 * Delete attachments associated with a chat (for chat.delete command)
 * Removes attachment records from ATTACHMENTS store only if they are not used in other chats.
 * Uses deduplication: one attachment file can be shared across multiple messages/chats.
 */
export async function deleteChatAttachments(chatId: string): Promise<void> {
  // Step 1: Collect all contentHashes from attachments in this chat's messages
  const chatAttachmentHashes = new Set<string>();
  
  await withWriteQueue(() =>
    withTimeout(
      new Promise<void>((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.MESSAGES, 'readonly');
        const index = store.index('chatId');
        const request = index.openCursor(chatId);
        
        request.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor) {
            const message = cursor.value as StoredMessage;
            if (message.attachments && Array.isArray(message.attachments)) {
              for (const att of message.attachments) {
                if (att.contentHash) {
                  chatAttachmentHashes.add(att.contentHash);
                }
              }
            }
            cursor.continue();
          } else {
            resolve();
          }
        };
        request.onerror = () => reject(request.error);
      }),
      10000,
      'deleteChatAttachments: collect from chat timed out'
    )
  );
  
  if (chatAttachmentHashes.size === 0) {
    return; // No attachments in this chat
  }
  
  // Step 2: Build a map of contentHash -> Set<chatId> across ALL messages
  const hashChatsMap = new Map<string, Set<string>>();
  
  await withWriteQueue(() =>
    withTimeout(
      new Promise<void>((resolve, reject) => {
        const store = getStore(MESSAGE_STORES.MESSAGES, 'readonly');
        const request = store.openCursor();
        
        request.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor) {
            const message = cursor.value as StoredMessage;
            if (message.attachments && Array.isArray(message.attachments)) {
              for (const att of message.attachments) {
                if (att.contentHash) {
                  const hash = att.contentHash;
                  if (!hashChatsMap.has(hash)) {
                    hashChatsMap.set(hash, new Set());
                  }
                  hashChatsMap.get(hash)!.add(message.chatId);
                }
              }
            }
            cursor.continue();
          } else {
            resolve();
          }
        };
        request.onerror = () => reject(request.error);
      }),
      30000, // 30 seconds for full scan (large DBs)
      'deleteChatAttachments: scan all messages timed out'
    )
  );
  
  // Step 3: Determine which hashes are used ONLY in this chat
  const hashesToDelete = new Set<string>();
  for (const hash of chatAttachmentHashes) {
    const chats = hashChatsMap.get(hash);
    if (!chats || (chats.size === 1 && chats.has(chatId))) {
      hashesToDelete.add(hash);
    }
  }
  
  // Step 4: Delete attachment records from ATTACHMENTS store
  for (const hash of hashesToDelete) {
    await withAttachmentWriteQueue(() =>
      withTimeout(
        new Promise<void>((resolve, reject) => {
          void (async () => {
          const db = await initMessagesDB();
          const transaction = db.transaction(MESSAGE_STORES.ATTACHMENTS, 'readwrite');
          const store = transaction.objectStore(MESSAGE_STORES.ATTACHMENTS);
          const request = store.delete(hash);
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        })().catch(reject);
        }),
        5000,
        `deleteChatAttachments: delete ${hash} timed out`
      )
    );
  }
}

/**
 * Remove participant from chat (for participant.remove and chat.leave commands)
 * Note: Participants are stored in Chat object (Zustand), not in IndexedDB.
 * This function is a no-op for IndexedDB, but kept for API consistency.
 */
export async function removeParticipantFromChat(
  _chatId: string,
  _userId: string
): Promise<void> {
  // Participants are managed via Zustand store and server sync.
  // No IndexedDB operation needed.
  return Promise.resolve();
}

/**
 * Update chat participants (for participant.add/role_update commands)
 * Note: Participants are stored in Chat object (Zustand), not in IndexedDB.
 * This function is a no-op for IndexedDB, but kept for API consistency.
 */
export async function updateChatParticipants(
  _chatId: string,
  _participants: { userId: string; role: string }[]
): Promise<void> {
  // Participants are managed via Zustand store and server sync.
  // No IndexedDB operation needed.
  return Promise.resolve(  );
}

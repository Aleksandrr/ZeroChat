/**
 * Reaction records: store/delete/aggregate per message.
 * Extracted from db.ts (RULES.md §1.11).
 */
import type { MessageReactionRecord } from './db-core.js';
import {
  getStore,
  MESSAGE_STORES,
  withAutoReinit,
  withTimeout,
  withWriteQueue,
} from './db-core.js';

// ==================== Reaction Operations ====================

/**
 * Store a reaction (add or update)
 * Idempotent: if reaction exists, it's a no-op (client handles toggle logic)
 */
export async function storeReaction(
  messageId: string,
  userId: string,
  emoji: string
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.MESSAGE_REACTIONS, 'readwrite');
        const id = `${messageId}:${userId}:${emoji}`;
        
        // Check if already exists (idempotency)
        const getRequest = store.get(id);
        getRequest.onsuccess = () => {
          if (getRequest.result) {
            // Reaction already exists, skip
            return;
          }
          // Insert new reaction
          const putRequest = store.put({
            id,
            messageId,
            userId,
            emoji,
            createdAt: Date.now(),
          });
          putRequest.onsuccess = () => undefined;
          putRequest.onerror = () => { throw putRequest.error; };
        };
        getRequest.onerror = () => { throw getRequest.error; };
      }),
      5000,
      'storeReaction timed out'
    )
  );
}

/**
 * Delete a reaction
 */
export async function deleteReaction(
  messageId: string,
  userId: string,
  emoji: string
): Promise<void> {
  return withWriteQueue(() =>
    withTimeout(
      withAutoReinit(async () => {
        const store = getStore(MESSAGE_STORES.MESSAGE_REACTIONS, 'readwrite');
        const id = `${messageId}:${userId}:${emoji}`;
        const request = store.delete(id);
        request.onsuccess = () => undefined;
        request.onerror = () => { throw request.error; };
      }),
      5000,
      'deleteReaction timed out'
    )
  );
}

/**
 * Get all reactions for a message
 */
export async function getReactionsForMessage(messageId: string): Promise<MessageReactionRecord[]> {
  return new Promise((resolve, reject) => {
    const store = getStore(MESSAGE_STORES.MESSAGE_REACTIONS);
    const index = store.index('messageId');
    const request = index.getAll(messageId);
    request.onsuccess = () => resolve(request.result as MessageReactionRecord[]);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Get reaction counts for a message (aggregated by emoji)
 * Returns Map<emoji, { count: number; users: string[] }>
 */
export async function getReactionCounts(messageId: string): Promise<Map<string, { count: number; users: string[] }>> {
  const reactions = await getReactionsForMessage(messageId);
  const map = new Map<string, { count: number; users: string[] }>();
  
  for (const reaction of reactions) {
    const existing = map.get(reaction.emoji) || { count: 0, users: [] };
    map.set(reaction.emoji, {
      count: existing.count + 1,
      users: [...existing.users, reaction.userId],
    });
  }
  
  return map;
}

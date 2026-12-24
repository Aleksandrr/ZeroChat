/**
 * Quoted-message cache: loads reply targets that are outside the
 * currently loaded page from IndexedDB (chat-scoped, sender-resolved)
 * with pending-load dedup. Extracted from ChatMessages.tsx
 * (RULES.md §1.11); logic preserved verbatim.
 */

import { useCallback, useRef, useState } from 'react';

import { resolveDisplayName } from '@/lib/contacts/contacts-utils';
import { getMessage } from '@/lib/messages/db';
import type { Attachment, Chat, Message } from '@/types';

import { normalizeMessageId } from './chat-message-utils';

export function useQuotedMessages(chat: Chat | null | undefined) {
  // Cache for quoted messages that are not in the current page
  const [quotedMessagesCache, setQuotedMessagesCache] = useState<Map<string, Message>>(new Map());
  const pendingQuotedLoadsRef = useRef<Set<string>>(new Set());

  const loadQuotedMessage = useCallback(async (replyToId: string, currentChatId: string): Promise<void> => {
    const normalizedId = normalizeMessageId(String(replyToId));
    
    // Skip if already in cache or already loading
    if (quotedMessagesCache.has(normalizedId) || pendingQuotedLoadsRef.current.has(normalizedId)) {
      return;
    }
    
    // Mark as loading
    pendingQuotedLoadsRef.current.add(normalizedId);
    
    try {
      // Load from IndexedDB using the original replyToId (not normalized)
      const stored = await getMessage(replyToId);
      if (!stored) {
        console.warn('[ChatMessages] Quoted message not found in DB:', { replyToId, chatId: currentChatId });
        return;
      }
      
      // Ensure the message belongs to the current chat
      if (stored.chatId !== currentChatId) {
        console.warn('[ChatMessages] Quoted message from different chat:', { 
          replyToId, 
          storedChatId: stored.chatId, 
          currentChatId 
        });
        return;
      }
      
      // Convert StoredMessage to Message
      // Find sender from current chat participants to get displayName
      let sender = chat?.participants.find(p => p.id === stored.senderId);
      
      // If not found, resolve using contacts/cache/server
      if (!sender) {
        const isForwarded = stored.metadata?.forwardedFrom !== undefined;
        const resolvedName = await resolveDisplayName(stored.senderId, currentChatId, isForwarded);
        sender = {
          id: stored.senderId,
          username: resolvedName,
          displayName: resolvedName,
        };
      }
      
      const message: Message = {
        id: stored.id,
        chatId: stored.chatId,
        senderId: stored.senderId,
        senderUsername: stored.senderUsername,
        sender: sender || undefined, // Include full sender object if available
        content: stored.content,
        type: (stored.type as Message['type']) || 'TEXT',
        status: stored.status === 'delivered' ? 'DELIVERED' : stored.status === 'read' ? 'READ' : 'SENT',
        createdAt: new Date(stored.timestamp).toISOString(),
        replyTo: stored.replyTo,
        replyToOriginalSenderId: stored.replyToOriginalSenderId,
        metadata: stored.metadata,
        attachments: stored.attachments?.map(att => ({
          id: att.id,
          type: att.type,
          fileName: att.fileName,
          size: att.size,
          mimeType: att.mimeType,
          data: att.data,
          contentHash: att.contentHash,
        })) as Attachment[],
      };
      
      // Cache it
      setQuotedMessagesCache(prev => {
        const next = new Map(prev);
        next.set(normalizedId, message);
        return next;
      });
    } catch (error) {
      console.error('[ChatMessages] Failed to load quoted message:', error, { replyToId, chatId: currentChatId });
    } finally {
      pendingQuotedLoadsRef.current.delete(normalizedId);
    }
    }, [quotedMessagesCache, chat?.participants]);

  // Clear the cache when the chat changes to avoid showing messages from
  // other chats. F3 fix: also clear the pending-loads guard so that
  // re-entering this chat (or loading a different one) can re-fetch any
  // quoted messages that were in-flight when we left. Without this, the
  // Set would keep stale IDs forever and silently skip reloads.
  const clearQuotedMessages = useCallback(() => {
    setQuotedMessagesCache(new Map());
    pendingQuotedLoadsRef.current.clear();
  }, []);

  return { quotedMessagesCache, loadQuotedMessage, clearQuotedMessages };
}

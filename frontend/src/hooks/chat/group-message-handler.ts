/**
 * Incoming group-message pipeline: SKDM intake, SenderKey decryption,
 * attachment extraction, IndexedDB persistence, unread accounting and
 * the three-layer chat-list update (context + query cache + coordinator).
 * Extracted from useGroupChat.ts (RULES.md §1.11); body preserved verbatim.
 */

import type { QueryClient } from '@tanstack/react-query';

import type { SignalContextType } from '@/contexts/SignalContext';
import type { WebSocketContextType } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';
import { chatListCoordinator } from '@/lib/chat-coordinator';
import { CALL_KEY_EVENT, type CallKeyEventPayload, parseCallKeyEvent } from '@/lib/livekit/e2ee-keys';
import { resetUnreadCount, setUnreadCount, storeMessage } from '@/lib/messages/db';
import * as signalLib from '@/lib/signal';
import { base64ToUint8Array } from '@/lib/utils/buffer';
import { uuid } from '@/lib/utils/uuid';
import { queryKeys } from '@/queries/keys';
import { useUnreadStore } from '@/stores';
import type { Attachment,Chat, Message } from '@/types';
import type { GroupMessagePayload } from '@/types/chat';
export interface GroupMessageHandlerDeps {
  signal: SignalContextType;
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  activeChatRef?: React.MutableRefObject<Chat | null> | undefined;
  currentUserId: string;
  ws: WebSocketContextType;
  chats: Chat[];
  queryClient: QueryClient;
}

export async function processGroupMessage(
  payload: GroupMessagePayload,
  deps: GroupMessageHandlerDeps,
): Promise<boolean> {
  const { signal, setChats, activeChatRef, currentUserId, ws, chats, queryClient } = deps;
console.log('[useGroupChat] Received group message:', {
  chatId: payload.chatId,
  senderUserId: payload.senderUserId,
  messageId: payload.messageId,
  timestamp: payload.timestamp,
  hasContent: !!payload.content,
  contentLength: payload.content?.length,
  hasSenderKeyDistribution: !!payload.senderKeyDistribution,
  hasAttachments: !!payload.attachments,
  attachmentCount: payload.attachments?.length
});

try {
  const senderDeviceIdNum = payload.senderDeviceId ? parseInt(payload.senderDeviceId, 10) : 1;

  // Resolve senderUsername from chats if not provided
  let senderUsername = payload.senderUsername;
  if (!senderUsername && chats) {
    const chat = chats.find(c => c.id === payload.chatId);
    const sender = chat?.participants.find(p => p.id === payload.senderUserId);
    senderUsername = sender?.username || sender?.displayName;
  }
  console.log('[useGroupChat] Resolved senderUsername:', senderUsername);

 // Normalize replyTo - handle both string and object cases (same as useChatWebSocket.ts)
 let normalizedReplyTo: string | undefined;
if (payload.replyTo) {
  if (typeof payload.replyTo === 'string') {
    normalizedReplyTo = payload.replyTo;
  } else if (typeof payload.replyTo === 'object' && payload.replyTo !== null && 'id' in payload.replyTo) {
    normalizedReplyTo = (payload.replyTo as { id: string }).id;
  }
}
// Also check metadata.replyTo if normalizedReplyTo is still undefined
if (!normalizedReplyTo && payload.metadata?.replyTo) {
  const metaReplyTo = payload.metadata.replyTo;
  if (typeof metaReplyTo === 'string') {
    normalizedReplyTo = metaReplyTo;
  } else if (typeof metaReplyTo === 'object' && metaReplyTo !== null && 'id' in metaReplyTo) {
    normalizedReplyTo = (metaReplyTo as { id: string }).id;
  }
}

// Extract replyToOriginalSenderId from metadata (for forwarded message replies)
const replyToOriginalSenderId = ((payload.metadata as Record<string, unknown> | undefined)?.replyTo as { originalSenderId?: string } | undefined)?.originalSenderId;

// If the message includes a Sender Key Distribution Message (SKDM),
// process it first so we can decrypt subsequent SenderKeyMessages
// from this sender.
//
// IMPORTANT (F1 fix): use `processSenderKeyDistribution` (expects an
// SKDM blob as produced by `createSenderKeyDistribution`), NOT
// `addSenderKey` (which expects a raw exported SenderKey state as
// used by the cross-device group_sync flow). Calling `addSenderKey`
// here would import garbage into the SenderKey store and leave the
// recipient unable to decrypt the message body that follows.
if (payload.senderKeyDistribution) {
  try {
    const skdmBytes = base64ToUint8Array(payload.senderKeyDistribution);
    await signalLib.processSenderKeyDistribution(
      payload.chatId,
      payload.senderUserId,
      senderDeviceIdNum,
      skdmBytes
    );
  } catch {
    // Continue anyway - maybe we already have the key
  }
}

const ciphertext = base64ToUint8Array(payload.content);

// Message type 4 = Sender Key message (group message)
let decryptedContent = await signal.decryptGroupMessage(
  payload.chatId,
  payload.senderUserId,
  senderDeviceIdNum,
  ciphertext,
  4 // MessageType::SenderKey
);
console.log('[useGroupChat] Message decrypted, content length:', decryptedContent.length);

// Parse attachments from decrypted content (same as useChatWebSocket.ts)
let extractedAttachments: Attachment[] = [];
try {
  const parsed = JSON.parse(decryptedContent);
  if (parsed.attachments && Array.isArray(parsed.attachments)) {
    extractedAttachments = (parsed.attachments as unknown[]).map((att): Attachment => {
      const a = att as {
        id: string;
        type: 'image' | 'video' | 'audio' | 'file';
        fileName?: string;
        size: number;
        mimeType: string;
        data: string;
        contentHash?: string;
      };
      return {
        id: a.id,
        type: a.type,
        fileName: a.fileName || 'unnamed',
        size: a.size,
        mimeType: a.mimeType,
        data: a.data, // Base64 data (encrypted in transit, now decrypted)
        contentHash: a.contentHash || a.id,
      };
    });
    // For messages with attachments, use the text field (or empty if missing)
    if (typeof parsed === 'object' && parsed !== null && 'text' in parsed) {
      decryptedContent = (parsed as { text?: string }).text ?? '';
    } else {
      decryptedContent = '';
    }
  }
} catch {
  // Not JSON, decryptedContent remains the original decrypted string
}

// Determine message type based on attachments
let messageType: Message['type'] = 'TEXT';
if (extractedAttachments.length > 0 && extractedAttachments[0]) {
  const firstAttachmentType = extractedAttachments[0].type;
  if (firstAttachmentType === 'image') {
    messageType = 'IMAGE';
  } else if (firstAttachmentType === 'video') {
    messageType = 'VIDEO';
  } else if (firstAttachmentType === 'audio') {
    messageType = 'AUDIO';
  } else {
    messageType = 'FILE';
  }
}

// E2EE call key (iter58): recognize the call_key payload in the
// DECRYPTED content and broadcast it on the window bus — this feeds the
// group accept path's waitForCallKey() (previously only the history-scan
// fallback worked, the live event was never dispatched anywhere).
const callKeyEvent = parseCallKeyEvent({ content: decryptedContent });
if (callKeyEvent) {
  window.dispatchEvent(
    new CustomEvent<CallKeyEventPayload>(CALL_KEY_EVENT, { detail: callKeyEvent }),
  );
}
// UI-visible text: transport artifacts get a localized placeholder —
// the raw JSON stays ONLY in the stored history (the late-join key scan
// reads it) and never reaches previews or bubbles.
const displayContent = callKeyEvent ? t('call.keyPreview') : decryptedContent;

const newMessage: Message = {
  id: payload.messageId || uuid(),
  chatId: payload.chatId,
  senderId: payload.senderUserId,
  senderUsername,
  content: displayContent,
  type: messageType,
  attachments: extractedAttachments.length > 0 ? extractedAttachments : undefined,
  status: 'DELIVERED',
  createdAt: new Date(payload.timestamp || Date.now()).toISOString(),
  replyTo: normalizedReplyTo,
  replyToOriginalSenderId,
  metadata: payload.metadata,
};

// Save decrypted message to IndexedDB
await storeMessage({
  id: newMessage.id,
  chatId: payload.chatId,
  senderId: payload.senderUserId,
  senderUsername,
  senderDeviceId: senderDeviceIdNum,
  content: decryptedContent,
  timestamp: payload.timestamp || Date.now(),
  createdAt: Date.now(),
  messageType: 4, // Sender Key message
  isOutgoing: false,
  status: 'delivered',
  type: messageType,
  attachments: extractedAttachments.length > 0 ? extractedAttachments : undefined,
  isPinned: false,
  editedAt: 0,
  replyTo: normalizedReplyTo,
  replyToOriginalSenderId,
  metadata: payload.metadata,
  });
  console.log('[useGroupChat] Message stored in IndexedDB');

  // Update unread count using value from backend (source of truth)
  // Backend sends unreadCount in payload - use it directly
  const isActiveChat = activeChatRef?.current?.id === payload.chatId;
  const isSelfDelivery = payload.isSelfDelivery === true || payload.senderUserId === currentUserId;
  const messageId = payload.messageId || uuid();
  const messageUnreadCount = payload.unreadCount;
 
 // Determine the unreadCount to use:
 // - If self-delivery: always 0 (own message)
 // - If in active chat: reset to 0 (user seeing it immediately)
 // - Otherwise: use value from backend (backend is source of truth)
 let newUnreadCount: number;
 
 if (isSelfDelivery) {
   newUnreadCount = 0;
   await resetUnreadCount(payload.chatId);
   // Sync with Zustand store
   useUnreadStore.getState().resetUnreadCount(payload.chatId);
 } else if (isActiveChat) {
   newUnreadCount = 0;
   await resetUnreadCount(payload.chatId);
   // Sync with Zustand store
   useUnreadStore.getState().resetUnreadCount(payload.chatId);
 } else if (messageUnreadCount !== undefined) {
   // Use value from backend as source of truth
   newUnreadCount = messageUnreadCount;
   await setUnreadCount(payload.chatId, messageUnreadCount);
   // Sync with Zustand store
   useUnreadStore.getState().setUnreadCount(payload.chatId, messageUnreadCount);
 } else {
   // Fallback - shouldn't happen but just in case
   newUnreadCount = 0;
 }

// Update chats list (three layers: context + query cache + coordinator —
// ChatList renders `queryChats ?? contextChats`, and the coordinator's
// 60s STALE_TIME cache would otherwise undo the real-time update)
const applyGroupMessage = (prev: Chat[]): Chat[] => {
  const chatExists = prev.some(c => c.id === payload.chatId);

  if (!chatExists) {
    // Create new group chat if it doesn't exist
    const newChat: Chat = {
      id: payload.chatId,
      type: 'group',
      name: t('chatList.groupFallback'), // Will be updated when chat list is refreshed
      participants: [], // Will be populated on next loadChats
      lastMessage: {
        id: payload.messageId,
        content: displayContent,
        senderId: payload.senderUserId,
        chatId: payload.chatId,
        type: messageType,
        attachments: extractedAttachments.length > 0 ? extractedAttachments : undefined,
        createdAt: newMessage.createdAt,
        timestamp: newMessage.createdAt,
      },
      unreadCount: newUnreadCount,
      createdAt: newMessage.createdAt,
      updatedAt: newMessage.createdAt,
    };

    // Trigger chat list refresh to get full group info from backend
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('zerochat:sync-complete'));
    }, 100);

    return [newChat, ...prev];
  }

  return prev.map(chat => {
    if (chat.id === payload.chatId) {
      return {
        ...chat,
        lastMessage: {
          id: payload.messageId,
          content: displayContent,
          senderId: payload.senderUserId,
          chatId: payload.chatId,
          type: messageType,
          attachments: extractedAttachments.length > 0 ? extractedAttachments : undefined,
          createdAt: newMessage.createdAt,
          timestamp: newMessage.createdAt,
        },
        updatedAt: newMessage.createdAt,
        unreadCount: newUnreadCount,
      };
    }
    return chat;
  });
};

setChats(applyGroupMessage);
queryClient.setQueryData<Chat[]>(queryKeys.chats.lists(), (prev) =>
  prev ? applyGroupMessage(prev) : prev,
);
chatListCoordinator.patchChats(applyGroupMessage);

// Side effect moved out of the state updater:
if (isActiveChat && ws) {
  ws.sendMarkRead(payload.chatId, [messageId]);
}

  // Invalidate queries to refresh messages
  void queryClient.invalidateQueries({
    queryKey: queryKeys.messages.chat(payload.chatId),
  });
  console.log('[useGroupChat] Invalidated messages queries for chat:', payload.chatId);
  
  // Invalidate chats cache to refresh sidebar
  void queryClient.invalidateQueries({
    queryKey: queryKeys.chats.lists(),
  });
  console.log('[useGroupChat] Invalidated chats list queries');

 return true;
  } catch (err) {
console.error('[useGroupChat] Failed to decrypt group message:', err);
return false;
  }
}

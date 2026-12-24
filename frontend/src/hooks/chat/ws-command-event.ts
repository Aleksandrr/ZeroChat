/**
 * Command-event pipeline for chats: folder/chat mutations, participant
 * echoes (incl. SenderKey rotation broadcast P0-5), mute/archive
 * notifications and cross-tab service-worker fan-out.
 * Extracted from useChatWebSocket.ts (RULES.md §1.11); logic verbatim.
 */

import type { QueryClient } from '@tanstack/react-query';
import type React from 'react';

import type { SignalContextType } from '@/contexts/SignalContext';
import { t } from '@/i18n';
import { getCommandBus } from '@/lib/command-bus';
import { resolveDisplayName } from '@/lib/contacts/contacts-utils';
import type { FolderRecord } from '@/lib/messages/db';
import {
  addChatToFolder,
  type ChatMetadata,
  deleteChatAttachments,
  deleteChatMessages,
  deleteChatMetadata,
  deleteFolder,
  getChatMetadata,
  getFolder,
  removeChatFromFolder,
  storeFolder,
  updateChatArchiveStatus,
  updateChatMetadata,
  updateChatMuteStatus,
  updateChatPinStatus,
} from '@/lib/messages/db';
import { base64ToUint8Array } from '@/lib/utils/buffer';
import { queryKeys } from '@/queries/keys';
import { toast } from '@/stores/toast-store';
import type { Chat } from '@/types';

import { applyMessageCommandEcho } from './ws-command-message-ops';

/** Дедупликация тостов media.delivery_refused: одно и то же вложение от
 * одного получателя (мультидевайс) не спамит повторами в этом окне. */
const MEDIA_REFUSAL_TOAST_DEDUP_MS = 60 * 1000;
const mediaRefusalToasts = new Map<string, number>();


export interface CommandEventDeps {
  user: { id: string } | null;
  signal: SignalContextType;
  setChats: React.Dispatch<React.SetStateAction<Chat[]>>;
  activeChatRef: React.MutableRefObject<Chat | null>;
  queryClient: QueryClient;
}

export async function processCommandEvent(
  data: Record<string, unknown>,
  deps: CommandEventDeps,
): Promise<void> {
  const { user, signal, setChats, activeChatRef, queryClient } = deps;
    try {
      
      const event = data as {
        commandId?: string;
        commandType?: string;
        payload?: Record<string, unknown>;
        metadata?: { encrypted?: boolean };
        issuer?: { userId: string; deviceId: number; signalDeviceId?: number; chatRole?: 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER' };
        result?: unknown;
      };

     const { commandType, payload, metadata, issuer, result } = event;

      if (!commandType || !payload) {
        console.warn('[useChatWebSocket] Invalid command_event:', event);
        return;
      }

      // CRITICAL FIX: Check if Signal is initialized (wasm ready) for commands that need encryption/decryption
      // Some commands (like command.retry) require Signal operations
      const commandsRequiringSignal = ['command.retry', 'command.decrypt'];
      if (commandsRequiringSignal.some(cmd => commandType.startsWith(cmd)) && !signal.isInitialized) {
        console.warn('[useChatWebSocket] Signal not initialized, dropping command_event:', commandType);
        return;
      }

     // Decrypt if encrypted
    let processedPayload = payload;

    // Check for Signal-encrypted payload (EncryptedPayload format:
    // { encryptedBase64: string, encryptionType: 'signal_pqxdh' })
    if (payload.encryptedBase64 && payload.encryptionType) {
      try {
        const commandBus = getCommandBus();
        if (commandBus) {
          // Get the sender's signal device ID from issuer metadata.
          // The issuer object in command events has { userId, deviceId }
          // where deviceId is the WS device UUID, not the Signal device ID.
          // We need to resolve it — for now, try all active sessions.
          // The decryptFn in CommandBus handles session lookup by UUID.
          // FIX: Signal sessions are keyed by (userId, signalDeviceId).
          // The issuer's WS `deviceId` is a session UUID ("dev_…") and
          // was previously passed here, so decryption always looked up
          // the wrong (non-existent) session and the command was
          // silently dropped.
          const decrypted = await commandBus.decryptCommandPayload(
            payload.encryptedBase64 as string,
            issuer?.userId || '',
            (issuer as { signalDeviceId?: number })?.signalDeviceId || issuer?.deviceId || 1,
          );
          processedPayload = decrypted;
        } else {
          console.error('[useChatWebSocket] CommandBus not available for decryption');
          return;
        }
      } catch (decryptError) {
        console.error('[useChatWebSocket] Failed to decrypt command:', decryptError);
        return;
      }
    } else if (metadata?.encrypted && payload.encrypted && payload.messageType) {
      // Legacy encryption format (pre-command-bus)
      try {
        const encryptedBase64 = payload.encrypted as string;
        const ciphertext = base64ToUint8Array(encryptedBase64);
        const decrypted = await signal.decrypt(
          issuer?.userId || '',
          issuer?.deviceId || 1,
          ciphertext,
          payload.messageType as number
        );
        processedPayload = JSON.parse(decrypted);
      } catch (decryptError) {
        console.error('[useChatWebSocket] Failed to decrypt legacy command:', decryptError);
        return;
      }
    }

    // Process command
    // GV2 (feature 2026-12-23): shared persistence for system-message cases —
    // one helper instead of three copies of the dynamic-import + try/catch.
    // Declared BEFORE the switch: lexical declarations directly inside case
    // blocks are forbidden (no-case-declarations).
    async function persistSystemMessage(
      chatId: string,
      text: string,
      meta: Record<string, unknown>,
      invalidateChats = false,
    ): Promise<void> {
      try {
        const { addSystemMessage } = await import('@/lib/messages/db');
        await addSystemMessage(chatId, text, meta);
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(chatId) });
        if (invalidateChats) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        }
      } catch (e) {
        console.warn('[useChatWebSocket] F8: failed to persist system message:', e);
      }
    }

    switch (commandType) {
      // ============ MESSAGE COMMANDS ============
      case 'message.delete':
      case 'message.edit':
      case 'message.pin':
      case 'message.unpin':
      case 'message.react':
      case 'message.unreact': {
        await applyMessageCommandEcho(commandType, { payload, event, processedPayload, queryClient });
        break;
      }

      // ============ CHAT COMMANDS ============
      case 'chat.mute': {
        const mutePayload = processedPayload as { chatId: string; mutedUntil?: string | null };
        const mutedUntil = mutePayload.mutedUntil ? new Date(mutePayload.mutedUntil).getTime() : null;
        await updateChatMuteStatus(mutePayload.chatId, mutedUntil);
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'chat.unmute': {
        const unmutePayload = processedPayload as { chatId: string };
        await updateChatMuteStatus(unmutePayload.chatId, null);
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'chat.archive': {
        const archivePayload = processedPayload as { chatId: string };
        await updateChatArchiveStatus(archivePayload.chatId, true);
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'chat.unarchive': {
        const unarchivePayload = processedPayload as { chatId: string };
        await updateChatArchiveStatus(unarchivePayload.chatId, false);
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'chat.pin': {
        const chatPinPayload = processedPayload as { chatId: string };
        await updateChatPinStatus(chatPinPayload.chatId, true);
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'chat.unpin': {
        const chatUnpinPayload = processedPayload as { chatId: string };
        await updateChatPinStatus(chatUnpinPayload.chatId, false);
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'chat.delete': {
        const deleteChatPayload = processedPayload as { chatId: string };
        // Delete attachments first (before messages)
        await deleteChatAttachments(deleteChatPayload.chatId);
        // Delete all messages
        await deleteChatMessages(deleteChatPayload.chatId);
        // Delete chat metadata
        await deleteChatMetadata(deleteChatPayload.chatId);
        // Remove chat from list
        setChats(prev => prev.filter(chat => chat.id !== deleteChatPayload.chatId));
        // Clear active chat if the deleted chat was open
        if (activeChatRef.current?.id === deleteChatPayload.chatId) {
          activeChatRef.current = null;
        }
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.all });
        break;
      }

      case 'chat.leave': {
        const leaveChatPayload = processedPayload as { chatId: string };
        // Remove chat from list (user left the chat)
        setChats(prev => prev.filter(chat => chat.id !== leaveChatPayload.chatId));
        // Clear active chat if the left chat was open
        if (activeChatRef.current?.id === leaveChatPayload.chatId) {
          activeChatRef.current = null;
        }
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'chat.update': {
        const updateChatPayload = processedPayload as { chatId: string; updates: Record<string, unknown> };

        // Update Chat in store for name/avatar changes
        const chatFields: Partial<Chat> = {};
        if ('name' in updateChatPayload.updates) chatFields.name = updateChatPayload.updates.name as string;
        if ('avatar' in updateChatPayload.updates) chatFields.avatar = updateChatPayload.updates.avatar as string;

        if (Object.keys(chatFields).length > 0) {
          setChats(prev => prev.map(chat =>
            chat.id === updateChatPayload.chatId ? { ...chat, ...chatFields } : chat
          ));
        }

        // Update ChatMetadata for command bus fields
        const metadataUpdates: Partial<ChatMetadata> = {};
        if ('description' in updateChatPayload.updates) metadataUpdates.description = updateChatPayload.updates.description as string | null;
        if ('isMuted' in updateChatPayload.updates) metadataUpdates.isMuted = updateChatPayload.updates.isMuted as boolean;
        if ('mutedUntil' in updateChatPayload.updates) {
          const mutedUntil = updateChatPayload.updates.mutedUntil as string | null;
          metadataUpdates.mutedUntil = mutedUntil ? new Date(mutedUntil).getTime() : null;
        }
        if ('isPinned' in updateChatPayload.updates) metadataUpdates.isPinned = updateChatPayload.updates.isPinned as boolean;
        if ('isArchived' in updateChatPayload.updates) metadataUpdates.isArchived = updateChatPayload.updates.isArchived as boolean;

        if (Object.keys(metadataUpdates).length > 0) {
          // Get current metadata to provide all required fields
          const currentMetadata = await getChatMetadata(updateChatPayload.chatId);
          if (currentMetadata) {
            const updatedMetadata: ChatMetadata = {
              ...currentMetadata,
              ...metadataUpdates,
              updatedAt: Date.now(),
            };
            await updateChatMetadata(updatedMetadata);
          }
        }

        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

                 // ============ FOLDER COMMANDS ============
       case 'folder.create': {
         const createPayload = processedPayload as { commandId: string; name: string; color: string | null; order: number };
         const createResult = result as { folderId: string } | undefined;
         const folderId = createResult?.folderId;
         if (!folderId) {
           console.error('[useChatWebSocket] folder.create missing result.folderId', { commandId: createPayload.commandId, result });
           break;
         }
         const folder: FolderRecord = {
           id: folderId,
           userId: user!.id,
           name: createPayload.name,
           color: createPayload.color,
           order: createPayload.order,
           createdAt: Date.now(),
           updatedAt: Date.now(),
         };
         await storeFolder(folder);
         void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
         break;
       }


      case 'folder.update': {
        const updatePayload = processedPayload as { folderId: string; updates: Record<string, unknown> };
        const currentFolder = await getFolder(updatePayload.folderId);
        if (!currentFolder) {
          console.warn('[useChatWebSocket] Folder not found for update:', updatePayload.folderId);
          break;
        }

        const updatedFolder: FolderRecord = {
          ...currentFolder,
          name: 'name' in updatePayload.updates ? updatePayload.updates.name as string : currentFolder.name,
          color: 'color' in updatePayload.updates ? (updatePayload.updates.color as string | null) : currentFolder.color,
          order: 'order' in updatePayload.updates ? (updatePayload.updates.order as number) : currentFolder.order,
          updatedAt: Date.now(),
        };
        await storeFolder(updatedFolder);
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'folder.delete': {
        const deletePayload = processedPayload as { folderId: string; moveChatsTo: string | null };
        await deleteFolder(deletePayload.folderId);
        // If moveChatsTo is specified, we need to move chats to another folder
        // This would be handled by separate folder.add_chat commands from server
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'folder.add_chat': {
        const addChatPayload = processedPayload as { folderId: string; chatId: string };
        // NOTE: db.addChatToFolder signature is (chatId, folderId) — the
        // arguments were previously swapped, writing a mirrored record
        // with folderId in the chatId slot, which silently broke folder
        // membership.
        await addChatToFolder(addChatPayload.chatId, addChatPayload.folderId);
        // Update chat's folderId in local state
        setChats(prev => prev.map(chat =>
          chat.id === addChatPayload.chatId ? { ...chat, folderId: addChatPayload.folderId } : chat
        ));
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'folder.remove_chat': {
        const removeChatPayload = processedPayload as { folderId: string; chatId: string };
        // NOTE: db.removeChatFromFolder signature is (chatId, folderId).
        await removeChatFromFolder(removeChatPayload.chatId, removeChatPayload.folderId);
        // Remove chat from folder (set folderId to undefined)
        setChats(prev => prev.map(chat =>
          chat.id === removeChatPayload.chatId ? { ...chat, folderId: undefined } : chat
        ));
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

      case 'folder.reorder': {
                    // For reorder, we need the full list of chats in the folder to update their orders
        // Since we don't have that info, we'll just invalidate the cache
        // The actual reordering should be done via a separate query to get updated folder state
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
        break;
      }

       // ============ SYSTEM COMMANDS ============
       case 'system.clear_chat': {
         const clearPayload = processedPayload as { chatId: string };
         await deleteChatMessages(clearPayload.chatId);
         void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(clearPayload.chatId) });
         break;
       }

       // ============ DEVICE COMMANDS ============
       // (device.verification_request is now handled globally in WebSocketContext)

       // system.export_chat / system.report_message cases removed
       // (directive 2026-09-24, #62): export is client-side, reports
       // have no moderation inbox.

       // ============ MEDIA COMMANDS ============
       // Тост автору вложения: устройство получателя не смогло принять
       // его (квота хранилища девайса заполнена — директива владельца
       // 2026-09-19). Показываем ТОЛЬКО адресату (payload.userId === me);
       // само-эхо (issuer === me) и дубликаты от мультидевайса получателя
       // подавляются.
       case 'media.delivery_refused': {
         const refusal = processedPayload as {
           userId: string;
           chatId: string;
           messageId: string;
           fileName?: string;
           size?: number;
         };
         if (refusal.userId === user?.id && issuer?.userId !== user?.id) {
           const dedupKey = `${refusal.messageId}:${issuer?.userId ?? 'unknown'}`;
           const now = Date.now();
           const lastShown = mediaRefusalToasts.get(dedupKey);
           if (lastShown === undefined || now - lastShown > MEDIA_REFUSAL_TOAST_DEDUP_MS) {
             mediaRefusalToasts.set(dedupKey, now);
             void (async () => {
               const refuserName = await resolveDisplayName(issuer!.userId, refusal.chatId, false).catch(() => '');
               const who = refuserName || t('messages.system.recipient');
               toast.warning(
                 t('messages.system.mediaRefusedTitle'),
                 refusal.fileName
                   ? t('messages.system.mediaRefusedBodyWithFile', { who, file: refusal.fileName })
                   : t('messages.system.mediaRefusedBody', { who }),
               );
             })();
           }
         }
         break;
       }

       // F8: System messages emitted by the backend on group
       // creation + participant add. We persist a local SYSTEM
       // message into IndexedDB and invalidate the messages query
       // so the chat UI re-fetches and shows the new system line.
       //
       // The backend's `broadcastSystemEvent` (see
       // back/src/ws/handler/handlers/command-handlers.ts) sends
       // these to ALL participants (including the creator / the
       // newly-added user), so every client sees the same system
       // message — no client-side annotation needed.
       // (GV2 cases below use the shared persistSystemMessage helper.)

       case 'system.chat_created': {
         const sysPayload = processedPayload as {
           chatId: string;
           chatType: string;
           name?: string;
           createdBy: { userId: string; username: string };
           createdAt: number;
         };
         try {
           const { addSystemMessage } = await import('@/lib/messages/db');
           const groupName = sysPayload.name || t('messages.system.unnamed');
           await addSystemMessage(
             sysPayload.chatId,
             t('messages.system.groupCreated', { name: groupName }),
             {
               kind: 'chat_created',
               chatType: sysPayload.chatType,
               name: sysPayload.name,
               createdBy: sysPayload.createdBy,
               createdAt: sysPayload.createdAt,
             },
           );
           void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(sysPayload.chatId) });
         } catch (e) {
           console.warn('[useChatWebSocket] F8: failed to add system.chat_created message:', e);
         }
         break;
       }

       case 'system.participant_joined': {
         const sysPayload = processedPayload as {
           chatId: string;
           userId: string;
           username: string;
           joinedAt: number;
           inviterId?: string;
         };
         try {
           const { addSystemMessage } = await import('@/lib/messages/db');
           await addSystemMessage(
             sysPayload.chatId,
             t('messages.system.joined', { name: sysPayload.username }),
             {
               kind: 'participant_joined',
               userId: sysPayload.userId,
               username: sysPayload.username,
               joinedAt: sysPayload.joinedAt,
               inviterId: sysPayload.inviterId,
             },
           );
           void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(sysPayload.chatId) });
           // GV2: the member list changed — refresh the chat list so the
           // newly-ACTIVE member appears for everyone.
           void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
         } catch (e) {
           console.warn('[useChatWebSocket] F8: failed to add system.participant_joined message:', e);
         }
         break;
       }

       // ==================== GV2 private groups (feature 2026-12-23) ====================

       case 'system.participant_invited': {
         const sysPayload = processedPayload as {
           chatId: string; userId: string; username: string;
           invitedAt: number; inviterId: string;
         };
         await persistSystemMessage(
           sysPayload.chatId,
           t('messages.system.invited', { name: sysPayload.username }),
           { kind: 'participant_invited', userId: sysPayload.userId, username: sysPayload.username,
             invitedAt: sysPayload.invitedAt, inviterId: sysPayload.inviterId },
           true, // the invited user's client must see the group appear
         );
         break;
       }

       case 'system.participant_left': {
         const sysPayload = processedPayload as {
           chatId: string; userId: string; username: string; leftAt: number;
           reason: 'left_voluntarily' | 'removed_by_admin' | 'banned'; removedBy?: string;
         };
         const text =
           sysPayload.reason === 'banned'
             ? t('messages.system.banned', { name: sysPayload.username })
             : sysPayload.reason === 'removed_by_admin'
               ? t('messages.system.removed', { name: sysPayload.username })
               : t('messages.system.left', { name: sysPayload.username });
         await persistSystemMessage(
           sysPayload.chatId,
           text,
           { kind: 'participant_left', userId: sysPayload.userId, username: sysPayload.username,
             leftAt: sysPayload.leftAt, reason: sysPayload.reason, removedBy: sysPayload.removedBy },
           true,
         );
         break;
       }

       case 'system.participant_unbanned': {
         const sysPayload = processedPayload as {
           chatId: string; userId: string; unbannedBy: string; unbannedAt: number;
         };
         await persistSystemMessage(
           sysPayload.chatId,
           t('messages.system.unbanned'),
           { kind: 'participant_unbanned', userId: sysPayload.userId,
             unbannedBy: sysPayload.unbannedBy, unbannedAt: sysPayload.unbannedAt },
         );
         break;
       }



      default:
        // Unhandled command type
    }

    // Broadcast to other tabs via Broadcast Channel (if available)
    const bc = (window as Window & { broadcastChannel?: BroadcastChannel }).broadcastChannel;
    if (navigator.serviceWorker && bc) {
      bc.postMessage({
        type: 'command_event',
        command: commandType,
        payload: processedPayload,
      });
    }
  } catch (error) {
    console.error('[useChatWebSocket] Failed to handle command_event:', error);
  }
}

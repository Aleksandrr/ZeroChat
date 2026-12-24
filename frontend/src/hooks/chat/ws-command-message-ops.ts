/**
 * Message-command echo handlers for the command-event pipeline:
 * delete/edit/pin/unpin/react server echoes with local IndexedDB
 * application, issuer-authority checks (E2EE) and query invalidation.
 * Extracted from ws-command-event.ts (RULES.md §1.11); logic verbatim.
 */

import type { QueryClient } from '@tanstack/react-query';

import {
  addMessageReaction,
  deleteMessageFromDB,
  getMessage,
  pinMessage,
  removeMessageReaction,
  unpinMessage,
  updateMessageContent,
} from '@/lib/messages/db';
import { queryKeys } from '@/queries/keys';

export interface MessageCommandOpsDeps {
  payload: Record<string, unknown>;
  event: {
    /** issuer обогащается сервером: chatRole проставляется для GROUP/CHANNEL
     *  (модерация message.delete, итерация #56). */
    issuer?: { userId: string; deviceId: number; chatRole?: 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER' };
  };
  processedPayload: Record<string, unknown>;
  queryClient: QueryClient;
}

/**
 * SECURITY (E2EE): the server can only verify chat membership for
 * encrypted commands — it cannot check that the issuer is the original
 * message author. Compares the command issuer against the locally
 * stored original message.
 *
 * МОДЕРАЦИЯ (итерация #56): чужое сообщение может быть удалено, если
 * сервер пометил issuer модерационной ролью в ЭТОМ чате (chatRole —
 * server-authoritative, проставляется в broadcastCommandEvent только
 * для GROUP/CHANNEL). Плоская модель зеркалит серверную
 * permissions.canDeleteMessage: MODERATOR/ADMIN/OWNER; сообщения OWNER
 * защищены — но роль автора получатель может не знать (участник мог
 * выйти), поэтому защита владельца здесь не дублируется: за
 * pending-строки её уже применил сервер, а злонамеренный модератор
 * действует в пределах выданной роли (как в Telegram).
 */
const MODERATION_ROLES: ReadonlySet<string> = new Set(['OWNER', 'ADMIN', 'MODERATOR']);

async function canIssuerMutateMessage(
  messageId: string,
  issuer: { userId?: string; chatRole?: string } | undefined,
  commandType: 'message.delete' | 'message.edit',
): Promise<boolean> {
  if (!issuer?.userId) return false;
  const stored = await getMessage(messageId);
  if (!stored) return true; // нет локальной копии — применяем (как раньше)
  if (stored.senderId === issuer.userId) return true; // автор
  if (commandType === 'message.delete') {
    // Модерационное удаление чужого — по server-enriched роли.
    return issuer.chatRole !== undefined && MODERATION_ROLES.has(issuer.chatRole);
  }
  // message.edit: только автор (модерация не редактирует чужое).
  return false;
}

/** Apply a message.* command echo to the local IndexedDB + queries. */
export async function applyMessageCommandEcho(
  commandType: string,
  deps: MessageCommandOpsDeps,
): Promise<void> {
  const { event, processedPayload, queryClient } = deps;

  switch (commandType) {
    case 'message.delete': {
      const deletePayload = processedPayload as { messageId: string; chatId: string };
      if (!(await canIssuerMutateMessage(deletePayload.messageId, event.issuer, 'message.delete'))) {
        console.warn('[useChatWebSocket] Rejected message.delete: issuer is not the message author and has no moderation role');
        break;
      }
      await deleteMessageFromDB(deletePayload.messageId);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(deletePayload.chatId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists() });
      break;
    }

    case 'message.edit': {
      const editPayload = processedPayload as { messageId: string; chatId: string; content: string; editTimestamp: number };
      if (!(await canIssuerMutateMessage(editPayload.messageId, event.issuer, 'message.edit'))) {
        console.warn('[useChatWebSocket] Rejected message.edit: issuer is not the message author');
        break;
      }
      await updateMessageContent(editPayload.messageId, editPayload.content, editPayload.editTimestamp);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(editPayload.chatId) });
      break;
    }

    case 'message.pin': {
      const pinPayload = processedPayload as { messageId: string; chatId: string; pinTimestamp: number };
      await pinMessage(pinPayload.messageId, pinPayload.pinTimestamp);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(pinPayload.chatId) });
      break;
    }

    case 'message.unpin': {
      const unpinPayload = processedPayload as { messageId: string; chatId: string };
      await unpinMessage(unpinPayload.messageId);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(unpinPayload.chatId) });
      break;
    }

    case 'message.react': {
      const reactPayload = processedPayload as { messageId: string; chatId: string; emoji: string; userId: string };
      // SECURITY: use the server-enriched issuer userId (authoritative),
      // NOT the payload userId (attacker-controlled inside the E2EE
      // envelope — anyone could react “as” another participant).
      const reactingUserId = event.issuer?.userId || reactPayload.userId;
      await addMessageReaction(reactPayload.messageId, reactingUserId, reactPayload.emoji);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(reactPayload.chatId) });
      break;
    }

    case 'message.unreact': {
      const unreactPayload = processedPayload as { messageId: string; chatId: string; emoji: string; userId: string };
      // SECURITY: same as message.react — issuer userId is authoritative.
      const unreactingUserId = event.issuer?.userId || unreactPayload.userId;
      await removeMessageReaction(unreactPayload.messageId, unreactingUserId, unreactPayload.emoji);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.chat(unreactPayload.chatId) });
      break;
    }
  }
}

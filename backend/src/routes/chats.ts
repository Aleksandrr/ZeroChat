/**
 * Chats Routes
 *
 * API для управления чатами - приватными и групповыми.
 * Все endpoints требуют аутентификации.
 *
 * NOTE: Messages are sent via WebSocket only (multi_message).
 * REST API for messages was removed - messages stored in IndexedDB on client.
 *
 * Decomposed (RULES.md §1.11): schemas → chats-schemas.ts,
 * group/participant/invite routes → chats-groups.ts.
 */
import { FastifyInstance, FastifyRequest } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import {
  createPrivateChat,
  getChatById,
  getUserChats,
  markAsRead,
  CHAT_CONSTANTS,
} from '../services/chats.js';
import { createChatSchema, markAsReadSchema, handleChatError } from './chats-schemas.js';
import { visibleLastSeen, visibleStatus } from '../utils/presence-privacy.js';
import { chatGroupRoutes } from './chats-groups.js';

// GET /chats/system и GET /chats/favorites удалены (директива
// «вычищаем лишнее api», #63): ни одного вызова из UI — системные
// уведомления пишет бэкенд сам (auth → sendNewLoginNotification),
// «Избранное» — клиентская IDB-фича (useFavorites + WS-синк).


export const chatRoutes = async (fastify: FastifyInstance) => {
  // Rate limit для создания чатов
  const createChatRateLimit = {
    timeWindow: CHAT_CONSTANTS.RATE_LIMIT_WINDOW,
    max: CHAT_CONSTANTS.RATE_LIMIT_MAX,
    keyGenerator: (request: FastifyRequest) => `${request.ip}:${request.url}`,
  };

  // ==================== CREATE CHAT ====================
  fastify.post('/chats', {
    schema: createChatSchema,
    preHandler: authenticate,
    config: { rateLimit: createChatRateLimit },
    handler: async (request, reply) => {
      try {
        const { contactUsername } = request.body as {
          contactUsername: string;
        };
        const currentUserId = request.user!.userId;

        const { chat } = await createPrivateChat({
          currentUserId,
          contactUsername,
        });

        const contactParticipant = chat.participants.find(
          (p) => p.userId !== currentUserId
        );

        return {
          success: true,
          data: {
            chatId: chat.id,
            chatType: 'PRIVATE' as const,
            participants: chat.participants,
            x3dhStatus: contactParticipant?.needsSession ? 'pending' : 'initiated',
            requiresPreKeyFetch: contactParticipant?.needsSession ?? false,
          },
        };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== GET CHAT BY ID ====================
  fastify.get('/chats/:chatId', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { chatId } = request.params as { chatId: string };
        const currentUserId = request.user!.userId;

        const chat = await getChatById(chatId, currentUserId);

        return {
          success: true,
          data: {
            id: chat.id,
            name: chat.name,
            type: chat.type,
            avatar: chat.avatar,
            // Description was missing from this serializer — the group-edit
            // dialog reads it from the single-chat endpoint, so a saved
            // description came back as null on every re-open.
            description: chat.description,
            isGroup: chat.isGroup,
            createdAt: chat.createdAt,
            updatedAt: chat.updatedAt,
            participants: chat.chatUsers.map((cu) => ({
              userId: cu.user.id,
              username: cu.user.username,
              displayName: cu.user.displayName,
              avatar: cu.user.avatar,
              status: visibleStatus(cu.user),
              lastSeen: visibleLastSeen(cu.user),
              role: cu.role,
              joinedAt: cu.joinedAt,
            })),
            lastMessages: chat.messages,
          },
        };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== GET USER CHATS ====================
  fastify.get('/chats', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const currentUserId = request.user!.userId;
        const chats = await getUserChats(currentUserId);

        return {
          success: true,
          data: chats,
        };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== MARK AS READ ====================
  fastify.post('/chats/:chatId/read', {
    schema: markAsReadSchema,
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { chatId } = request.params as { chatId: string };
        const { messageIds } = request.body as { messageIds?: string[] };
        const userId = request.user!.userId;

        const result = await markAsRead({ chatId, userId, messageIds });

        return {
          success: true,
          data: result,
        };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // iter66 (директива владельца, висела с iter63): REST DELETE /chats/:chatId
  // удалён — UI удаляет чаты через WS-команду chat.delete (services/chat-purge.ts
  // общий для обоих путей, см. iter59). Мёртвая поверхность атаки срезана.
  // Ещё один REST-кандидат на удаление — DELETE /auth/sessions (revoke-all):
  // UI использует только /auth/sessions/:sessionId.

  // Group/participant/invite routes live in chats-groups.ts
  await fastify.register(chatGroupRoutes);
};

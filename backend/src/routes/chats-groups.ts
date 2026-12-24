/**
 * Group chat routes: creation, group info, leaving, invite links.
 * Extracted from routes/chats.ts (RULES.md §1.11).
 *
 * (REST-трио /chats/:chatId/participants* удалено — директива
 *  «вычищаем лишнее api», #63: управление участниками живёт на WS-командах
 *  participant.add/remove/role_update.)
 */
import { FastifyInstance } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { avatarValidationError, validateAvatar } from '../services/avatar-validation.js';
import { listScheduledMessages, ScheduleError } from '../services/scheduled-messages.js';
import {
  createGroupChat,
  getGroupInfo,
  leaveGroup,
  createInviteLink,
  joinByInvite,
  resetInviteLink,
  revokeInviteLink,
  HistoryAccess,
} from '../services/chats.js';
import { sanitizeGroupName } from '../utils/sanitize.js';
import { createGroupSchema, inviteLinkSchema, handleChatError } from './chats-schemas.js';

export const chatGroupRoutes = async (fastify: FastifyInstance) => {
  fastify.post('/chats/group', {
    schema: createGroupSchema,
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { name, participants, requireApproval, historyAccess, avatar,
                attributesAccess, memberAddAccess, inviteLinkAccess } =
          request.body as {
            name: string;
            participants: string[];
            requireApproval?: boolean;
            historyAccess?: HistoryAccess;
            avatar?: string;
            attributesAccess?: 'OWNER_ONLY' | 'ADMIN_AND_OWNER' | 'ALL_MEMBERS';
            memberAddAccess?: 'OWNER_ONLY' | 'ADMIN_AND_OWNER' | 'ALL_MEMBERS';
            inviteLinkAccess?: 'ADMIN_AND_OWNER' | 'ALL_MEMBERS' | 'DISABLED';
          };
        const currentUserId = request.user!.userId;

        // Input normalization (audit rec. P1-1): group titles are free
        // text — NFKC + strip control/zero-width/bidi/angle-bracket
        // characters before storing. A title that sanitizes to empty
        // (e.g. only markup/invisible junk) is rejected instead of stored.
        const cleanName = sanitizeGroupName(name);
        if (!cleanName) {
          return reply.code(400).send({
            success: false,
            message: 'Group name is required',
          });
        }

        // Avatar system: data-URI with magic-byte + size validation.
        let cleanAvatar: string | undefined;
        if (avatar !== undefined && avatar !== null && avatar !== '') {
          const check = validateAvatar(avatar);
          if (!check.ok && check.reason !== 'empty') {
            return reply.code(400).send({
              success: false,
              message: avatarValidationError(check.reason),
            });
          }
          cleanAvatar = check.ok ? check.dataUri : undefined;
        }

        const group = await createGroupChat({
          currentUserId,
          name: cleanName,
          participantUsernames: participants,
          requireApproval,
          historyAccess,
          avatar: cleanAvatar,
          attributesAccess,
          memberAddAccess,
          inviteLinkAccess,
        });

        return {
          success: true,
          data: {
            chatId: group.id,
            name: group.name,
            type: group.type,
            isGroup: group.isGroup,
            requireApproval: group.requireApproval,
            historyAccess: group.historyAccess,
            participants: group.participants.map((p) => ({
              userId: p.userId,
              username: p.username,
              displayName: p.displayName,
              role: p.role,
              joinedAt: p.joinedAt,
            })),
          },
        };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== GET GROUP INFO ====================
  fastify.get('/chats/:chatId/group-info', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { chatId } = request.params as { chatId: string };
        const currentUserId = request.user!.userId;

        const info = await getGroupInfo(chatId, currentUserId);

        return {
          success: true,
          data: info,
        };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // REST-трио /chats/:chatId/participants* удалено (директива «вычищаем
  // лишнее api», #63): управление участниками — WS-команды
  // participant.add/remove/role_update (команда + правовой слой живы).

  // ==================== LEAVE GROUP ====================
  fastify.post('/chats/:chatId/leave', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { chatId } = request.params as { chatId: string };
        const currentUserId = request.user!.userId;

        await leaveGroup(chatId, currentUserId);

        return { success: true, message: 'You have left the group' };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== LIST SCHEDULED MESSAGES ====================
  // Reads go through REST (mutations go through the WS command bus —
  // message.schedule / message.schedule_cancel): the list is the
  // author's own pending rows for the chat.
  fastify.get('/chats/:chatId/scheduled', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { chatId } = request.params as { chatId: string };
        const currentUserId = request.user!.userId;

        const items = await listScheduledMessages(chatId, currentUserId);

        return { success: true, data: items };
      } catch (error) {
        if (error instanceof ScheduleError) {
          return reply.code(error.status).send({
            success: false,
            message: error.message,
          });
        }
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== CREATE INVITE LINK ====================
  fastify.post('/chats/:chatId/invite-link', {
    schema: inviteLinkSchema,
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { chatId } = request.params as { chatId: string };
        const { expiresInHours } = request.body as { expiresInHours?: number };
        const currentUserId = request.user!.userId;

        const result = await createInviteLink(chatId, currentUserId, expiresInHours);

        return {
          success: true,
          data: result,
        };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== GV2: REVOKE INVITE LINK (feature 2026-12-23) ====================
  fastify.delete('/chats/:chatId/invite-link', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { chatId } = request.params as { chatId: string };
        const currentUserId = request.user!.userId;
        await revokeInviteLink(chatId, currentUserId);
        return { success: true, data: { revoked: true } };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== GV2: RESET (ROTATE) INVITE LINK (feature 2026-12-23) ====================
  fastify.post('/chats/:chatId/invite-link/reset', {
    schema: inviteLinkSchema,
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { chatId } = request.params as { chatId: string };
        const { expiresInHours } = request.body as { expiresInHours?: number };
        const currentUserId = request.user!.userId;
        const result = await resetInviteLink(chatId, currentUserId, expiresInHours);
        return { success: true, data: result };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });

  // ==================== JOIN BY INVITE LINK ====================
  fastify.get('/chats/invite/:code', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { code } = request.params as { code: string };
        const currentUserId = request.user!.userId;

        const result = await joinByInvite(code, currentUserId);

        return {
          success: true,
          data: result,
        };
      } catch (error) {
        return handleChatError(error, reply, fastify.log);
      }
    },
  });
};

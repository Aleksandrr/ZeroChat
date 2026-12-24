/**
 * Zod-style JSON schemas and the shared ChatError mapper for the
 * /chats route family.
 * Extracted from routes/chats.ts (RULES.md §1.11).
 */
import { FastifyReply, FastifyBaseLogger } from 'fastify';
import { ChatError, CHAT_LIMITS } from '../services/chats.js';


export const createChatSchema = {
  body: {
    type: 'object',
    required: ['contactUsername'],
    properties: {
      contactUsername: {
        type: 'string',
        minLength: 2,
        description: 'Username контакта для создания 1:1 чата',
      },
    },
  },
  response: {
    200: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        data: {
          type: 'object',
          properties: {
            chatId: { type: 'string' },
            chatType: { type: 'string', enum: ['PRIVATE'] },
            participants: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  userId: { type: 'string' },
                  username: { type: 'string' },
                  deviceId: { type: 'string' },
                  needsSession: { type: 'boolean' },
                },
              },
            },
            x3dhStatus: {
              type: 'string',
              enum: ['initiated', 'completed', 'pending'],
            },
            requiresPreKeyFetch: { type: 'boolean' },
          },
        },
      },
    },
  },
};

export const createGroupSchema = {
  body: {
    type: 'object',
    required: ['name', 'participants'],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: CHAT_LIMITS.MAX_GROUP_NAME_LENGTH },
      participants: { 
        type: 'array', 
        items: { type: 'string' }, 
        minItems: 1,
        maxItems: CHAT_LIMITS.MAX_PARTICIPANTS_IN_BATCH,
      },
      requireApproval: { type: 'boolean' },
      historyAccess: { type: 'string', enum: ['ALL', 'FROM_NOW', 'NONE'] },
      // Avatar system: data-URI (semantic validation in the handler).
      avatar: { type: 'string', maxLength: 70_000 },
      // GV2 access controls (feature 2026-12-23)
      attributesAccess: { type: 'string', enum: ['OWNER_ONLY', 'ADMIN_AND_OWNER', 'ALL_MEMBERS'] },
      memberAddAccess: { type: 'string', enum: ['OWNER_ONLY', 'ADMIN_AND_OWNER', 'ALL_MEMBERS'] },
      inviteLinkAccess: { type: 'string', enum: ['ADMIN_AND_OWNER', 'ALL_MEMBERS', 'DISABLED'] },
    },
  },
};

export const markAsReadSchema = {
  params: {
    type: 'object',
    required: ['chatId'],
    properties: {
      chatId: { type: 'string' },
    },
  },
  body: {
    type: 'object',
    properties: {
      messageIds: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 100,
      },
    },
  },
  response: {
    200: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        data: {
          type: 'object',
          properties: {
            markedCount: { type: 'number' },
            chatId: { type: 'string' },
            readAt: { type: 'string' },
            messageIds: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
};

export const inviteLinkSchema = {
  body: {
    type: 'object',
    properties: {
      expiresInHours: { 
        type: 'number', 
        minimum: 1, 
        maximum: CHAT_LIMITS.MAX_INVITE_EXPIRY_HOURS,
      },
    },
  },
};

// ==================== Error Handler ====================

export function handleChatError(
  error: unknown,
  reply: FastifyReply,
  log: FastifyBaseLogger,
): { success: false; message: string; code?: string } {
  if (error instanceof ChatError) {
    // Set the status code on reply and return the body — Fastify sends
    // the returned value. Do NOT call reply.send() here as well, or
    // Fastify throws "Reply was already sent" on every error path
    // (e.g. GET /chats/:chatId/group-info on a private chat).
    reply.code(error.statusCode);
    return {
      success: false as const,
      message: error.message,
      code: error.code,
    };
  }

  log.error({ error: 'Chat operation failed', details: error });
  reply.code(500);
  return {
    success: false as const,
    message: 'Internal server error',
  };
}

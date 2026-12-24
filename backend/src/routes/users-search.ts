/**
 * User search route: paginated, rate-limited, privacy-filtered.
 * Extracted from routes/users.ts (RULES.md §1.11).
 */
import { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from '../prisma/client.js';
import { Prisma } from '@prisma/client';
import { authenticate } from '../middleware/auth.js';
import { decryptAvatarField } from '../services/avatar-at-rest.js';
import { visibleStatus } from '../utils/presence-privacy.js';

// Rate limit для поиска пользователей
const searchRateLimit = {
  timeWindow: '1 minute',
  max: 30,
  keyGenerator: (request: FastifyRequest) => `${request.ip}:${request.url}`,
};

// Types
interface SearchQuery {
  query: string;
  limit?: number;
  cursor?: string;
}

interface UserSearchResult {
  id: string;
  username: string;
  displayName?: string;
  avatar?: string;
  status: 'online' | 'offline' | 'away';
  publicIdentityKey?: string;
  deviceId?: number;  // Signal Protocol device ID for key exchange
}

export const userSearchRoutes = async (fastify: FastifyInstance) => {
  // ==================== SEARCH USERS ====================
  fastify.get<{ Querystring: SearchQuery }>('/users/search', {
    schema: {
      querystring: {
        type: 'object',
        required: ['query'],
        properties: {
          query: {
            type: 'string',
            minLength: 2,
            description: 'Search query (username or email, minimum 2 characters)',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            default: 20,
            description: 'Maximum number of results to return',
          },
          cursor: {
            type: 'string',
            description: 'Cursor for pagination',
          },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  username: { type: 'string' },
                  email: { type: 'string' },
                  avatar: { type: 'string', nullable: true },
                  status: { type: 'string', enum: ['online', 'offline', 'away'] },
                  publicIdentityKey: { type: 'string', nullable: true },
                },
              },
            },
            pagination: {
              type: 'object',
              properties: {
                nextCursor: { type: 'string', nullable: true },
                hasMore: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
    preHandler: authenticate,
    config: {
      rateLimit: searchRateLimit,
    },
    handler: async (request, reply) => {
      try {
        const { query, limit = 20, cursor } = request.query;
        const currentUserId = request.user!.userId;

        // Validate minimum length
        if (query.length < 2) {
          return reply.code(400).send({
            success: false,
            message: 'Search query must be at least 2 characters',
          });
        }

         // Build Prisma query with OR condition for username or displayName search
         const whereClause: Prisma.UserWhereInput = {
           OR: [
             {
               username: {
                 contains: query,
                 mode: 'insensitive',
               },
             },
             {
               displayName: {
                 contains: query,
                 mode: 'insensitive',
               },
             },
           ],
           NOT: {
             OR: [
               { id: currentUserId }, // Exclude current user
               { id: '00000000-0000-0000-0000-000000000001' } // Exclude system bot (ZeroChat)
             ]
           },
         };

        // Add cursor for pagination
        if (cursor) {
          whereClause.id = {
            gt: cursor, // Assuming cursor is user ID for forward pagination
          };
        }

        // Query users with device keys to get identity key and signalDeviceId
        const users = await prisma.user.findMany({
          where: whereClause,
          take: limit + 1, // Fetch one extra to check if there are more results
          orderBy: { username: 'asc' },
          select: {
            id: true,
            username: true,
            displayName: true,
            avatar: true,
            status: true,
            showOnlineStatus: true,
            deviceKeys: {
              where: { deviceId: 'default' }, // Get primary device identity key
              select: {
                identityKeyPub: true,
              },
              take: 1,
            },
            devices: {
              where: { isActive: true },
              select: {
                signalDeviceId: true,
              },
              take: 1,
            },
          },
        });

        // Check if there are more results
        const hasMore = users.length > limit;
        const results = hasMore ? users.slice(0, limit) : users;

        // Get next cursor
        let nextCursor: string | undefined;
        if (hasMore && results.length > 0) {
          const lastResult = results[results.length - 1];
          nextCursor = lastResult ? lastResult.id : undefined;
        }

        // Format response
        const formattedResults: UserSearchResult[] = results.map((user) => ({
          id: user.id,
          username: user.username,
          displayName: user.displayName ?? '',
          avatar: decryptAvatarField(user.avatar) ?? '',
          status: visibleStatus(user) as 'online' | 'offline' | 'away',
          publicIdentityKey: user.deviceKeys[0]?.identityKeyPub || '',
          deviceId: user.devices[0]?.signalDeviceId || 0,
        }));

        return {
          success: true,
          data: formattedResults,
          pagination: {
            nextCursor: nextCursor || undefined,
            hasMore,
          },
        };
      } catch (error) {
        fastify.log.error({ error: 'User search failed', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to search users',
        });
      }
    },
  });
};

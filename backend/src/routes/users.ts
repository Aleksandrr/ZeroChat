/**
 * Users Routes
 *
 * API для поиска пользователей и получения информации о пользователях.
 *
 * Decomposed (RULES.md §1.11): search → users-search.ts.
 */
import { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from '../prisma/client.js';
import { Prisma } from '@prisma/client';
import { ZodError, z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { decryptAvatarField, encryptAvatarField } from '../services/avatar-at-rest.js';
import { avatarValidationError, validateAvatar } from '../services/avatar-validation.js';
import { broadcastProfileUpdate } from '../ws/profile-events.js';
import type { ProfileUpdatePayload } from '../ws/profile-events.js';
import type { WebSocketManager } from '../ws/manager.js';
import { sanitizeDisplayName } from '../utils/sanitize.js';
import { visibleStatus } from '../utils/presence-privacy.js';
import {
  AccountDeletionError,
  deleteAccount,
} from '../services/account-deletion.js';
import { verifyPassword } from '../utils/password.js';
import { userSearchRoutes } from './users-search.js';

export const usersRoutes = async (fastify: FastifyInstance) => {
  await fastify.register(userSearchRoutes);

  // ==================== GET CURRENT USER DEVICES ====================
  fastify.get('/users/me/devices', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const currentUserId = request.user!.userId;
        const currentDeviceId = request.user!.deviceId;
        
        fastify.log.info({ userId: currentUserId, deviceId: currentDeviceId }, 'Fetching user devices');
        
        const devices = await prisma.device.findMany({
          where: { userId: currentUserId },
          select: {
            id: true,
            deviceId: true,
            name: true,
            type: true,
            lastSeen: true,
            isActive: true,
            createdAt: true,
          },
        });
        
        fastify.log.info({ userId: currentUserId, deviceCount: devices.length }, 'User devices retrieved');

        // Mark current device
        const devicesWithCurrentFlag = devices.map(device => ({
          ...device,
          isCurrentDevice: device.deviceId === currentDeviceId,
        }));

        return {
          success: true,
          data: devicesWithCurrentFlag,
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to get user devices', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to get user devices',
        });
      }
    },
  });

  // ==================== UPDATE CURRENT USER PROFILE ====================
  fastify.patch<{ Body: { username?: string; displayName?: string; avatar?: string | null; readReceipts?: boolean; showOnlineStatus?: boolean } }>('/users/me', {
    schema: {
      body: {
        type: 'object',
        properties: {
          username: {
            type: 'string',
            minLength: 3,
            maxLength: 50,
            description: 'User username (login, optional)',
          },
          displayName: {
            type: 'string',
            minLength: 1,
            maxLength: 100,
            description: 'User display name (optional)',
          },
          avatar: {
            type: ['string', 'null'],
            description: 'Avatar as data:image/*;base64 URI (≤ 48 KB decoded) or null to clear (optional)',
          },
          readReceipts: {
            type: 'boolean',
            description: 'Privacy: send/receive read receipts (optional)',
          },
          showOnlineStatus: {
            type: 'boolean',
            description: 'Privacy: broadcast/receive presence (optional)',
          },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            data: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                username: { type: 'string' },
                displayName: { type: 'string', nullable: true },
                avatar: { type: 'string', nullable: true },
                readReceipts: { type: 'boolean' },
                showOnlineStatus: { type: 'boolean' },
              },
            },
          },
        },
        400: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
          },
        },
        409: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
          },
        },
      },
    },
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const currentUserId = request.user!.userId;
        const { username, displayName, avatar, readReceipts, showOnlineStatus } = request.body as {
          username?: string;
          displayName?: string;
          avatar?: string | null;
          readReceipts?: boolean;
          showOnlineStatus?: boolean;
        };

        // Validate input using Zod
        const updateSchema = z.object({
          username: z.string().min(3).max(50).optional(),
          displayName: z.string().min(1).max(100).optional().or(z.string().length(0)),
          // Avatar (feature: avatar system): strict data-URI (see
          // avatar-validation.ts) — null / '' clears the avatar.
          avatar: z.string().max(70_000).nullable().optional(),
          // Privacy flags: strictly booleans (feature: privacy).
          readReceipts: z.boolean().optional(),
          showOnlineStatus: z.boolean().optional(),
        });

        try {
          updateSchema.parse({ username, displayName, avatar, readReceipts, showOnlineStatus });
        } catch (error) {
          if (error instanceof ZodError) {
            return reply.code(400).send({
              success: false,
              message: 'Validation error: Username (3-50 chars) and display name (1-100 chars)',
            });
          }
        }

        // Prepare update data
        const updateData: Prisma.UserUpdateInput = {};
        if (username !== undefined && username.trim() !== '') {
          // Check if username is already taken by another user
          const existingUser = await prisma.user.findFirst({
            where: {
              username: username,
              NOT: { id: currentUserId },
            },
          });
          if (existingUser) {
            return reply.code(409).send({
              success: false,
              message: 'Username is already taken',
            });
          }
          updateData.username = username;
        }
        if (displayName !== undefined) {
          // Input normalization (audit rec. P1-1): same policy as register —
          // NFKC + strip control/zero-width/bidi/angle-bracket characters
          // before storing, capped at 50 UTF-16 units (register-side limit;
          // the 100-unit zod bound above is the wider legacy PATCH bound —
          // the sanitizer enforces the consistent 50). Sanitizes-to-empty
          // clears the display name (pre-existing `|| null` semantics).
          updateData.displayName = sanitizeDisplayName(displayName) || null;
        }
        if (avatar !== undefined) {
          // Avatar system: strict data-URI validation (magic bytes + size).
          // null / '' means "clear the avatar".
          // At-rest: valid avatars are stored ENCRYPTED (avatar-at-rest) —
          // a DB dump alone must not reveal profile images.
          if (avatar === null || avatar === '') {
            updateData.avatar = null;
          } else {
            const check = validateAvatar(avatar);
            if (!check.ok && check.reason !== 'empty') {
              return reply.code(400).send({
                success: false,
                message: avatarValidationError(check.reason),
              });
            }
            updateData.avatar = check.ok ? encryptAvatarField(check.dataUri) : null;
          }
        }
        // Privacy flags (feature: privacy): server-enforced, symmetric.
        if (readReceipts !== undefined) {
          updateData.readReceipts = readReceipts;
        }
        if (showOnlineStatus !== undefined) {
          updateData.showOnlineStatus = showOnlineStatus;
        }

        // Ensure we have something to update
        if (Object.keys(updateData).length === 0) {
          return reply.code(400).send({
            success: false,
            message: 'No updates provided',
          });
        }

        // Update user
        const updatedUser = await prisma.user.update({
          where: { id: currentUserId },
          data: updateData,
          select: {
            id: true,
            username: true,
            displayName: true,
            avatar: true,
            readReceipts: true,
            showOnlineStatus: true,
          },
        });

        // Avatar system: fan out the profile change to online chat partners
        // and the author's own devices. Only the changed identity fields
        // travel — privacy flags are not broadcast. The avatar is decrypted
        // back to the data-URI form: clients render it directly.
        if ('avatar' in updateData || 'displayName' in updateData || 'username' in updateData) {
          const wsManager = (request.server as FastifyInstance & { wsManager?: WebSocketManager }).wsManager;
          if (wsManager) {
            const profileUpdate: ProfileUpdatePayload = { userId: updatedUser.id };
            if ('username' in updateData) profileUpdate.username = updatedUser.username;
            if ('displayName' in updateData) profileUpdate.displayName = updatedUser.displayName;
            if ('avatar' in updateData) profileUpdate.avatar = decryptAvatarField(updatedUser.avatar);
            await broadcastProfileUpdate(wsManager, profileUpdate);
          }
        }

        return {
          success: true,
          message: 'Profile updated successfully',
          data: {
            id: updatedUser.id,
            username: updatedUser.username,
            displayName: updatedUser.displayName ?? undefined,
            avatar: decryptAvatarField(updatedUser.avatar) ?? undefined,
            readReceipts: updatedUser.readReceipts,
            showOnlineStatus: updatedUser.showOnlineStatus,
          },
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to update user profile', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to update user profile',
        });
      }
    },
  });

  // ==================== DELETE ACCOUNT (privacy audit P0-1) ====================
  // Право на удаление (GDPR Art. 17 / 152-ФЗ ст. 9): транзакционный каскад
  // в services/account-deletion.ts. Подтверждение паролем обязательно.
  fastify.delete<{ Body: { password?: unknown } }>('/users/me', {
    preHandler: authenticate,
    config: {
      rateLimit: {
        // Деструктивный эндпоинт: 5 попыток/мин хватает и юзеру, и тестам
        // (env-оверрайд — общий паттерн auth-лимитов).
        timeWindow: '1 minute',
        max: parseInt(process.env['DELETE_ACCOUNT_RATE_LIMIT_MAX'] || '5', 10),
        keyGenerator: (request: FastifyRequest) => `${request.ip}:delete-account`,
      },
    },
    handler: async (request, reply) => {
      const userId = request.user!.userId;
      try {
        const { password } = request.body ?? {};
        if (typeof password !== 'string' || password.length === 0) {
          return reply.code(400).send({
            success: false,
            message: 'Password confirmation is required',
          });
        }

        // Подтверждение паролем (секрет никогда не логируется).
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { password: true },
        });
        const passwordOk = user
          ? await verifyPassword(password, user.password)
          : false;
        if (!passwordOk) {
          return reply.code(401).send({
            success: false,
            message: 'Invalid password',
          });
        }

        await deleteAccount(userId);

        // Cookie рефреша больше не валиден (токены каскаднуты) — чистим.
        reply.clearCookie('refreshToken', { path: '/' });

        // Живые WS-соединения пользователя — разрыв (дальнейшие кадры
        // ушли бы в никуда: юзера больше нет).
        const wsManager = (request.server as FastifyInstance & { wsManager?: WebSocketManager }).wsManager;
        if (wsManager) {
          for (const client of wsManager.getClientsByUserId(userId)) {
            if (client.isOpen()) client.close(4001, 'ACCOUNT_DELETED');
          }
        }

        fastify.log.info({ userId: 'redacted' }, 'Account deleted (user request)');

        return { success: true, message: 'Account deleted' };
      } catch (error) {
        if (error instanceof AccountDeletionError) {
          return reply.code(error.statusCode).send({
            success: false,
            message: error.message,
          });
        }
        fastify.log.error({ error: 'Failed to delete account', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to delete account',
        });
      }
    },
  });

  // ==================== DELETE DEVICE ====================
  fastify.delete<{ Params: { deviceId: string } }>('/users/me/devices/:deviceId', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { deviceId } = request.params;
        const currentUserId = request.user!.userId;
        const tokenDeviceId = request.user!.deviceId;

        // Find the device
        const device = await prisma.device.findFirst({
          where: {
            id: deviceId,
            userId: currentUserId,
          },
        });

        if (!device) {
          return reply.code(404).send({
            success: false,
            message: 'Device not found',
          });
        }

        // Check if trying to delete current device
        if (device.deviceId === tokenDeviceId) {
          return reply.code(400).send({
            success: false,
            message: 'Cannot delete current device. Use logout instead.',
          });
        }

        // Delete the device
        await prisma.device.delete({
          where: { id: deviceId },
        });

        // Also delete associated signal keys
        await prisma.deviceKeys.deleteMany({
          where: {
            deviceId: device.deviceId,
          },
        });

        return {
          success: true,
          message: 'Device deleted successfully',
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to delete device', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to delete device',
        });
      }
    },
  });

  // ==================== GET USER BY ID ====================
  fastify.get<{ Params: { userId: string } }>('/users/:userId', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { userId } = request.params;

        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            username: true,
            displayName: true,
            avatar: true,
            status: true,
            showOnlineStatus: true,
            createdAt: true,
            deviceKeys: {
              where: { deviceId: 'default' },
              select: {
                identityKeyPub: true,
                registrationId: true,
              },
              take: 1,
            },
          },
        });

        if (!user) {
          return reply.code(404).send({
            success: false,
            message: 'User not found',
          });
        }

        return {
          success: true,
          data: {
            id: user.id,
            username: user.username,
            displayName: user.displayName ?? undefined,
            avatar: decryptAvatarField(user.avatar) ?? undefined,
            status: visibleStatus(user) as 'online' | 'offline' | 'away',
            publicIdentityKey: user.deviceKeys[0]?.identityKeyPub ?? undefined,
            registrationId: user.deviceKeys[0]?.registrationId,
            createdAt: user.createdAt,
          },
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to get user', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to get user',
        });
      }
    },
  });
};

/**
 * Session management routes: current user, active sessions, session
 * revocation, device unregistration.
 * Extracted from routes/auth.ts (RULES.md §1.11).
 */
import { FastifyInstance } from 'fastify';
import { verifyAccessToken } from '../utils/jwt.js';
import { revokeRefreshToken } from '../utils/jwt.js';
import {
  getUserActiveSessions,
  unregisterDevice as backendUnregisterDevice
} from '../services/auth.js';
import { prisma } from '../prisma/client.js';

export const authSessionsRoutes = async (fastify: FastifyInstance) => {
  fastify.get('/me', {
    preHandler: async (request, reply) => {
      try {
        const authHeader = request.headers.authorization;
        
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return reply.code(401).send({
            success: false,
            message: 'No token provided',
          });
        }

        const token = authHeader.substring(7);
        const decoded = verifyAccessToken(token);
        
        // Добавляем decoded в request для использования в handler
        request.user = decoded;
      } catch (error) {
        fastify.log.error({ error: 'Token validation failed', details: error });
        return reply.code(401).send({
          success: false,
          message: 'Invalid token',
        });
      }
    },
    handler: async (request, reply) => {
      try {
        const { getUserById } = await import('../services/auth.js');
        const user = await getUserById(request.user!.userId);
        
        if (!user) {
          return reply.code(404).send({
            success: false,
            message: 'User not found',
          });
        }

        return {
          success: true,
          user,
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

  // ==================== GET USER SESSIONS ====================
  fastify.get('/sessions', {
    preHandler: async (request, reply) => {
      try {
        const authHeader = request.headers.authorization;
        
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return reply.code(401).send({
            success: false,
            message: 'No token provided',
          });
        }

        const token = authHeader.substring(7);
        const decoded = verifyAccessToken(token);
        request.user = decoded;
      } catch {
        return reply.code(401).send({
          success: false,
          message: 'Invalid token',
        });
      }
    },
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        const currentDeviceId = request.user!.deviceId;
        const sessions = await getUserActiveSessions(userId);

        return {
          success: true,
          sessions: sessions.map(session => ({
            id: session.id,
            deviceId: session.deviceId,
            createdAt: session.createdAt,
            expiresAt: session.expiresAt,
            // Enriched session info (feature: privacy/sessions):
            // device identity + isCurrent marker for the sessions UI.
            deviceName: session.deviceName ?? null,
            deviceType: session.deviceType ?? null,
            lastSeen: session.deviceLastSeen?.toISOString() ?? null,
            isCurrent: session.deviceId !== null && session.deviceId === currentDeviceId,
          })),
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to get sessions', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to get sessions',
        });
      }
    },
  });

  // ==================== REVOKE SESSION ====================
  fastify.delete('/sessions/:sessionId', {
    preHandler: async (request, reply) => {
      try {
        const authHeader = request.headers.authorization;
        
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return reply.code(401).send({
            success: false,
            message: 'No token provided',
          });
        }

        const token = authHeader.substring(7);
        const decoded = verifyAccessToken(token);
        request.user = decoded;
      } catch {
        return reply.code(401).send({
          success: false,
          message: 'Invalid token',
        });
      }
    },
    handler: async (request, reply) => {
      try {
        const { sessionId } = request.params as { sessionId: string };
        const userId = request.user!.userId;

        // SECURITY: IDOR fix — verify the session belongs to the
        // authenticated user before revoking it. Without this check,
        // any authenticated user could revoke any other user's
        // session by guessing/enumerating session IDs. We return
        // 404 (not 403) for non-owned sessions to avoid leaking
        // whether the session exists.
        const session = await prisma.refreshToken.findUnique({
          where: { id: sessionId },
          select: { userId: true },
        });
        if (!session || session.userId !== userId) {
          return reply.code(404).send({
            success: false,
            message: 'Session not found',
          });
        }

        await revokeRefreshToken(sessionId);

        return {
          success: true,
          message: 'Session revoked successfully',
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to revoke session', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to revoke session',
        });
      }
    },
  });

  // iter66 (директива владельца): DELETE /sessions (revoke-all) удалён —
  // UI отзывает сессии по одной через DELETE /auth/sessions/:sessionId.
  // Мёртвая поверхность атаки срезана (висела с iter63-аудита).

  // ==================== UNREGISTER DEVICE ====================
  // Полная дерегистрация устройства (удаление Signal ключей с сервера)
  fastify.delete('/unregister', {
    preHandler: async (request, reply) => {
      try {
        const authHeader = request.headers.authorization;
        
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return reply.code(401).send({
            success: false,
            message: 'No token provided',
          });
        }

        const token = authHeader.substring(7);
        const decoded = verifyAccessToken(token);
        request.user = decoded;
      } catch {
        return reply.code(401).send({
          success: false,
          message: 'Invalid token',
        });
      }
    },
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        // SECURITY: deviceId is REQUIRED for unregister — without
        // it we can't tell which device to wipe. Previously the
        // endpoint silently accepted a missing deviceId and passed
        // `undefined` to the service, which could wipe unexpected
        // state. We also accept an optional `password` field for
        // future destructive-operation re-auth.
        const { deviceId, password: _password } = request.body as { deviceId?: string; password?: string };

        if (!deviceId) {
          return reply.code(400).send({
            success: false,
            message: 'deviceId is required',
          });
        }

        await backendUnregisterDevice(userId, deviceId);

        return {
          success: true,
          message: 'Device unregistered successfully',
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to unregister device', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to unregister device',
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    },
  });
};

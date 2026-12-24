/**
 * Device Routes - API для управления устройствами
 *
 * Эндпоинты:
 * - GET /api/devices - Получить список устройств
 * - DELETE /api/devices/:id - Удалить устройство (выход с устройства)
 * - PATCH /api/devices/:id - Обновить имя устройства
 *
 * Согласно протоколу Sesame (docs/signal/sesame.md):
 * - Каждое устройство имеет уникальный DeviceID
 * - При удалении устройства отзываются токены и ключи
 *
 * Decomposed (RULES.md §1.11): shared auth → devices-shared.ts,
 * verification flow → devices-verification.ts.
 *
 * @see plans/этап-3-мультидевайс-и-синхронизация.md - Задача 3.1
 */
import { FastifyInstance } from 'fastify';
import {
  getUserDevices,
  removeDevice,
  updateDeviceName,
} from '../services/devices.js';
import { prisma } from '../prisma/client.js';
import { createProblemDetails } from '../utils/shared.js';
import { authPreHandler } from './devices-shared.js';
import { deviceVerificationRoutes } from './devices-verification.js';
import { backupCodesRoutes } from './backup-codes.js';

export const deviceRoutes = async (fastify: FastifyInstance) => {
  // ==================== GET /api/devices ====================
  // Получить список устройств текущего пользователя
  fastify.get('/devices', {
    preHandler: authPreHandler,
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        const currentDeviceId = request.user!.deviceId;

        const result = await getUserDevices(userId, currentDeviceId);

        return {
          success: true,
          devices: result.devices.map(d => ({
            id: d.id,
            device_uuid: d.deviceId,
            name: d.name,
            type: d.type,
            fingerprint: d.fingerprint,
            last_seen_at: d.lastSeen ? d.lastSeen.toISOString() : null,
            verified_at: d.verifiedAt ? d.verifiedAt.toISOString() : null,
            is_current: d.deviceId === currentDeviceId,
            created_at: d.createdAt.toISOString(),
          })),
          current_device_id: result.currentDeviceId,
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to get devices', details: error });
        return reply.code(500).send(createProblemDetails(
          'Internal Server Error',
          500,
          error instanceof Error ? error.message : 'Failed to get devices'
        ));
      }
    },
  });

  // ==================== DELETE /api/devices/:id ====================
  // Удалить устройство (выход с устройства)
  fastify.delete('/devices/:id', {
    preHandler: authPreHandler,
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        const currentDeviceId = request.user!.deviceId;
        const { id } = request.params as { id: string };

        // Проверяем, что пользователь не удаляет текущее устройство
        // (для этого есть /api/auth/logout)
        const device = await prisma.device.findFirst({
          where: { id, userId },
          select: { deviceId: true },
        });

        if (device && device.deviceId === currentDeviceId) {
          return reply.code(400).send(createProblemDetails(
            'Bad Request',
            400,
            'Cannot remove current device. Use /api/auth/logout instead.',
            'https://zerochat.app/errors/current-device-removal'
          ));
        }

        await removeDevice(userId, id);

        return {
          success: true,
          message: 'Device removed successfully',
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to remove device', details: error });
        
        if (error instanceof Error && error.message.includes('last active device')) {
          return reply.code(400).send(createProblemDetails(
            'Bad Request',
            400,
            error.message,
            'https://zerochat.app/errors/last-device'
          ));
        }

        if (error instanceof Error && error.message.includes('not found')) {
          return reply.code(404).send(createProblemDetails(
            'Not Found',
            404,
            error.message
          ));
        }

        return reply.code(500).send(createProblemDetails(
          'Internal Server Error',
          500,
          error instanceof Error ? error.message : 'Failed to remove device'
        ));
      }
    },
  });

  // ==================== PATCH /api/devices/:id ====================
  // Обновить имя устройства
  fastify.patch('/devices/:id', {
    preHandler: authPreHandler,
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        const { id } = request.params as { id: string };
        const { name } = request.body as { name?: string };

        if (!name || typeof name !== 'string') {
          return reply.code(400).send(createProblemDetails(
            'Bad Request',
            400,
            'Device name is required'
          ));
        }

        const updated = await updateDeviceName(userId, id, name);

        return {
          success: true,
          device: {
            id: updated.id,
            device_uuid: updated.deviceId,
            name: updated.name,
            type: updated.type,
            fingerprint: updated.fingerprint,
            last_seen_at: updated.lastSeen ? updated.lastSeen.toISOString() : null,
            verified_at: updated.verifiedAt ? updated.verifiedAt.toISOString() : null,
            created_at: updated.createdAt.toISOString(),
          },
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to update device', details: error });

        if (error instanceof Error && error.message.includes('not found')) {
          return reply.code(404).send(createProblemDetails(
            'Not Found',
            404,
            error.message
          ));
        }

        if (error instanceof Error && error.message.includes('must be between')) {
          return reply.code(400).send(createProblemDetails(
            'Bad Request',
            400,
            error.message
          ));
        }

        return reply.code(500).send(createProblemDetails(
          'Internal Server Error',
          500,
          error instanceof Error ? error.message : 'Failed to update device'
        ));
      }
    },
  });


  // Verification flow routes live in devices-verification.ts
  await fastify.register(deviceVerificationRoutes);

  // Backup codes routes (P0-1) live in backup-codes.ts
  await fastify.register(backupCodesRoutes);
};

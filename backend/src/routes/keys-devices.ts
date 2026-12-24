/**
 * Device key management: list user devices, delete device keys,
 * signal-device-id availability, keys health.
 * Extracted from routes/keys.ts (RULES.md §1.11).
 */
import { FastifyInstance } from 'fastify';
import { prisma } from '../prisma/client.js';
import { authenticate } from '../middleware/auth.js';

export const keysDeviceRoutes = async (fastify: FastifyInstance) => {
  fastify.get('/keys/devices/:userId', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const { userId } = request.params as { userId: string };

        // FIX: previously this used `select: { deviceKeys: {...} }` but
        // the `Device` schema has no relation to `DeviceKeys`. Query the
        // two models separately and join them in JS by `deviceId`.
        const devices = await prisma.device.findMany({
          where: {
            userId,
            isActive: true,
            signalDeviceId: { not: null },
          },
          select: {
            deviceId: true,
            signalDeviceId: true,
          },
        });

        const deviceIds = devices.map((d) => d.deviceId);
        const keysRows = deviceIds.length
          ? await prisma.deviceKeys.findMany({
              where: { userId, deviceId: { in: deviceIds } },
              select: {
                deviceId: true,
                registrationId: true,
                identityKeyPub: true,
              },
            })
          : [];

        const keysByDeviceId = new Map(keysRows.map((k) => [k.deviceId, k]));

        const devicesWithKeys = devices
          .map((device) => {
            const keys = keysByDeviceId.get(device.deviceId);
            if (!keys) return null;
            return {
              deviceId: device.signalDeviceId,
              identityKeyPub: keys.identityKeyPub,
              registrationId: keys.registrationId,
            };
          })
          .filter((d): d is { deviceId: number | null; identityKeyPub: string; registrationId: number } => d !== null);

        // FIX: previously this handler built `devicesWithKeys` but never
        // returned it, so Fastify always sent an empty body. The endpoint
        // was effectively broken.
        return { success: true, data: devicesWithKeys };
      } catch (error) {
        request.log.error({ error }, 'GET /keys/devices/:userId failed');
        return reply.code(500).send({ success: false, message: 'Internal server error' });
      }
    },
  });

  // DELETE /keys/device/:deviceId удалён (#63): ни одного вызова из UI —
  // удаление устройств живёт на DELETE /devices/:id (sessions-панель).

  // ==================== CHECK SIGNAL DEVICE ID AVAILABILITY ====================
  fastify.post('/keys/check-signal-device-id', {
    preHandler: authenticate,
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        const { signalDeviceId } = request.body as { signalDeviceId: number };

        if (!signalDeviceId || signalDeviceId < 1 || signalDeviceId > 127) {
          return reply.code(400).send({ 
            success: false, 
            message: 'Signal device ID must be between 1 and 127' 
          });
        }

        // Проверяем, используется ли этот Signal Device ID для данного пользователя.
        // NOTE: signalDeviceId is now per-user unique (see @@unique([userId, signalDeviceId])
        // in schema.prisma), so we cannot use findUnique on signalDeviceId alone —
        // filter by userId as well.
        const existingDevice = await prisma.device.findFirst({
          where: { userId, signalDeviceId },
        });

        const isAvailable = !existingDevice;

        return {
          success: true,
          data: {
            signalDeviceId,
            isAvailable,
            message: isAvailable 
              ? 'Signal device ID is available' 
              : 'Signal device ID is already in use',
          },
        };
      } catch (error) {
        fastify.log.error({ error });
        return reply.code(500).send({ success: false, message: 'Failed to check device ID' });
      }
    },
  });

  // GET /keys/health удалён (#63): дубль ops-эндпоинтов /health и
  // /health/detailed — ни одного вызова из UI.
};


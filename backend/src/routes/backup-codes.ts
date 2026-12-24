/**
 * Backup codes routes (P0-1 аудита итерации #44): одноразовые резервные
 * коды доступа — путь спасения при утере единственного верифицированного
 * устройства. Генерация/статус/верификация нового устройства кодом.
 * Выделено из routes/devices-verification.ts (RULES.md §1.11).
 */
import { FastifyInstance } from 'fastify';

import {
  BACKUP_CODE_MAX_ATTEMPTS,
  generateBackupCodes,
  getBackupCodesStatus,
  verifyAndConsumeBackupCode,
} from '../services/backup-codes.js';
import { prisma } from '../prisma/client.js';
import { createProblemDetails } from '../utils/shared.js';
import { authPreHandler } from './devices-shared.js';

export const backupCodesRoutes = async (fastify: FastifyInstance) => {
   // ==================== POST /api/devices/:id/verify-backup-code ====================
   // Верификация нового устройства ОДНОРАЗОВЫМ резервным кодом (P0-1):
   // путь спасения, когда ни одно верифицированное устройство не онлайн.
   fastify.post('/devices/:id/verify-backup-code', {
     preHandler: authPreHandler,
     handler: async (request, reply) => {
       try {
         const userId = request.user!.userId;
         const { id } = request.params as { id: string };
         const { code } = request.body as { code?: string };

         if (!code || typeof code !== 'string') {
           return reply.code(400).send(createProblemDetails(
             'Bad Request',
             400,
             'code is required'
           ));
         }

         const device = await prisma.device.findFirst({
           where: { deviceId: id, userId, isActive: true },
           select: { deviceId: true, verifiedAt: true, lockedUntil: true, failedAttempts: true },
         });

         if (!device) {
           return reply.code(404).send(createProblemDetails(
             'Not Found',
             404,
             'Device not found'
           ));
         }

         if (device.verifiedAt) {
           return reply.code(400).send(createProblemDetails(
             'Bad Request',
             400,
             'Device is already verified'
           ));
         }

         // Блокировка перебора: те же 15 минут, что и у 6-значного кода.
         if (device.lockedUntil && new Date(device.lockedUntil) > new Date()) {
           const retryAfter = Math.ceil((new Date(device.lockedUntil).getTime() - Date.now()) / 1000);
           return reply.code(429).send(createProblemDetails(
             'Too Many Requests',
             429,
             `Device is locked. Try again in ${retryAfter} seconds`
           ));
         }

         const result = await verifyAndConsumeBackupCode(userId, code);

         if (!result.success) {
           // Считаем неудачные попытки на устройстве; исчерпание — блокировка.
           const failedAttempts = device.failedAttempts + 1;
           const shouldLock = failedAttempts >= BACKUP_CODE_MAX_ATTEMPTS;
           await prisma.device.update({
             where: { deviceId: device.deviceId },
             data: {
               failedAttempts,
               ...(shouldLock ? { lockedUntil: new Date(Date.now() + 15 * 60 * 1000) } : {}),
             },
           });
           return reply.code(400).send(createProblemDetails(
             'Bad Request',
             400,
             shouldLock
               ? 'Maximum attempts exceeded. Device locked for 15 minutes.'
               : result.message,
             'https://zerochat.app/errors/backup-code-invalid'
           ));
         }

         // Код принят: верифицируем устройство тем же путём, что и 6-значный код.
         await Promise.all([
           prisma.device.update({
             where: { deviceId: device.deviceId },
             data: {
               verifiedAt: new Date(),
               lastCodeRequestAt: null,
               lockedUntil: null,
               generationCount: 0,
               failedAttempts: 0,
             },
           }),
           prisma.deviceVerificationCode.deleteMany({ where: { deviceId: device.deviceId } }),
         ]);

         return { success: true, verified: true };
       } catch (error) {
         fastify.log.error({ error: 'Failed to verify device with backup code', details: error });
         return reply.code(500).send(createProblemDetails(
           'Internal Server Error',
           500,
           error instanceof Error ? error.message : 'Failed to verify device with backup code'
         ));
       }
     },
   });

   // ==================== POST /api/devices/backup-codes ====================
   // Генерация нового набора резервных кодов. Только с ВЕРИФИЦИРОВАННОГО
   // устройства; регенерация аннулирует все прежние коды.
   // Открытый текст кодов возвращается РОВНО ОДИН РАЗ.
   fastify.post('/devices/backup-codes', {
     preHandler: authPreHandler,
     handler: async (request, reply) => {
       try {
         const userId = request.user!.userId;
         const requestingDeviceId = request.user!.deviceId;

         if (!requestingDeviceId) {
           return reply.code(403).send(createProblemDetails(
             'Forbidden',
             403,
             'Only verified devices can generate backup codes'
           ));
         }

         const requestingDevice = await prisma.device.findFirst({
           where: { deviceId: requestingDeviceId, userId, isActive: true },
           select: { verifiedAt: true },
         });

         if (!requestingDevice?.verifiedAt) {
           return reply.code(403).send(createProblemDetails(
             'Forbidden',
             403,
             'Only verified devices can generate backup codes'
           ));
         }

         const { codes } = await generateBackupCodes(userId);

         return { success: true, codes };
       } catch (error) {
         fastify.log.error({ error: 'Failed to generate backup codes', details: error });
         return reply.code(500).send(createProblemDetails(
           'Internal Server Error',
           500,
           error instanceof Error ? error.message : 'Failed to generate backup codes'
         ));
       }
     },
   });

   // ==================== GET /api/devices/backup-codes/status ====================
   fastify.get('/devices/backup-codes/status', {
     preHandler: authPreHandler,
     handler: async (request) => {
       const status = await getBackupCodesStatus(request.user!.userId);
       return { success: true, ...status };
     },
   })
};

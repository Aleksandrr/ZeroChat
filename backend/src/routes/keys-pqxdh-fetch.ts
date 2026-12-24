/**
 * PQXDH one-time prekeys + bundle fetch + key status.
 * Extracted from routes/keys.ts (RULES.md §1.11).
 */
import { FastifyInstance } from 'fastify';
import { prisma } from '../prisma/client.js';
import { authenticate } from '../middleware/auth.js';
import { keysPublishRateLimit, keysBundleRateLimit, isPublicKey, isPqPublicKey } from './keys-helpers.js';
import { verifyPreKeySignatureBase64 } from '../services/identity-pop.js';

export const keysPqxdhFetchRoutes = async (fastify: FastifyInstance) => {
  fastify.post('/keys/pqxdh/one-time', {
    preHandler: authenticate,
    config: { rateLimit: keysPublishRateLimit },
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        const jwtDeviceId = request.user!.deviceId;
        const { deviceId, ecOneTimePreKeys, pqOneTimePreKeys } = request.body as {
          deviceId: string;
          ecOneTimePreKeys?: Array<{ id: number; pub: string }>;
          pqOneTimePreKeys?: Array<{ id: number; pub: string; sig: string }>;
        };

        if (!deviceId) {
          return reply.code(400).send({ success: false, message: 'Missing deviceId' });
        }

        // SECURITY: JWT-based authentication only (HMAC requirement removed —
        // see /keys/pqxdh/publish for rationale). Real protection: JWT auth,
        // deviceId ownership check (below), and rate limiting.

        // SECURITY: Strict deviceId binding - deviceId must match JWT deviceId
        // This prevents users from updating other users' prekeys
        if (jwtDeviceId && jwtDeviceId !== deviceId) {
          // Also check if deviceId is registered to this user
          const device = await prisma.device.findFirst({
            where: { userId, deviceId },
          });
          if (!device) {
            return reply.code(403).send({ success: false, message: 'deviceId does not belong to this user' });
          }
        }

        // SECURITY: Проверка верификации устройства
        // Публикация ключей разрешена ТОЛЬКО для верифицированных устройств
        const deviceForVerification = await prisma.device.findFirst({
          where: {
            deviceId: deviceId,
            userId: userId,
            isActive: true,
          },
          select: {
            verifiedAt: true,
          },
        });

        if (!deviceForVerification) {
          return reply.code(404).send({
            success: false,
            message: 'Device not found',
          });
        }

        // Запрещаем если устройство не верифицировано
        if (!deviceForVerification.verifiedAt) {
          fastify.log.warn({
            userId,
            deviceId: deviceId,
            verifiedAt: deviceForVerification.verifiedAt,
          }, '[Keys] Unverified device attempted to publish one-time prekeys');
          
          return reply.code(403).send({
            success: false,
            message: 'Device verification required to publish Signal keys. Please verify this device first via /devices/:id/verify.',
          });
        }

        const deviceKeys = await prisma.deviceKeys.findUnique({
          where: { userId_deviceId: { userId, deviceId } },
        });

        if (!deviceKeys) {
          return reply.code(404).send({ success: false, message: 'Device keys not found' });
        }

        // ====================================================================
        // IDENTITY PROOF-OF-POSSESSION (feature directive 2026-12-23):
        // Kyber one-time prekeys are signed with the publisher's identity
        // key (sig over the prekey public key bytes — same libsignal format
        // the client's generateKyberPreKey produces). We verify every sig
        // against the STORED identityKeyPub BEFORE the transaction, so a
        // forged replenishment can never poison another user's session
        // setup. EC one-time prekeys are unsigned by Signal-protocol design
        // and stay shape+ownership validated only.
        // ====================================================================
        if (pqOneTimePreKeys && pqOneTimePreKeys.length > 0) {
          for (const pk of pqOneTimePreKeys) {
            if (!isPqPublicKey(pk.pub)) {
              return reply.code(400).send({ success: false, message: 'Invalid PQ prekey' });
            }
            if (!verifyPreKeySignatureBase64(deviceKeys.identityKeyPub, pk.pub, pk.sig)) {
              fastify.log.warn({
                userId,
                deviceId,
                preKeyId: pk.id,
              }, '[Keys] PQ one-time prekey signature failed PoP verification');
              return reply.code(403).send({
                success: false,
                code: 'PQ_SIGNATURE_INVALID',
                message: 'pqOneTimePreKeys.sig does not verify against your published identity key',
              });
            }
          }
        }

        await prisma.$transaction(async (tx) => {
          if (ecOneTimePreKeys) {
            for (const pk of ecOneTimePreKeys) {
              if (!isPublicKey(pk.pub)) {
                throw new Error('Invalid EC prekey');
              }
            }
            await tx.oneTimePreKey.createMany({
              data: ecOneTimePreKeys.map(pk => ({
                deviceKeysId: deviceKeys.id,
                preKeyId: pk.id,
                preKeyPub: pk.pub,
              })),
            });
          }

          if (pqOneTimePreKeys) {
            for (const pk of pqOneTimePreKeys) {
              if (!isPqPublicKey(pk.pub)) {
                throw new Error('Invalid PQ prekey');
              }
              // Signature validation deferred to client-side
            }
            await tx.pqOneTimePreKey.createMany({
              data: pqOneTimePreKeys.map(pk => ({
                deviceKeysId: deviceKeys.id,
                preKeyId: pk.id,
                preKeyPub: pk.pub,
                preKeySig: pk.sig,
              })),
            });
          }
        });

        return { success: true, message: 'One-time prekeys published' };
      } catch (error) {
        // Prisma errors often have enumerable props on a non-Error class;
        // pino would otherwise log them as `{}`. Capture name + message +
        // stack + any custom fields so 500s here are actually debuggable.
        const errInfo: Record<string, unknown> = {
          name: error instanceof Error ? error.name : typeof error,
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        };
        if (error && typeof error === 'object') {
          for (const key of Object.keys(error as object)) {
            try { errInfo[key] = (error as Record<string, unknown>)[key]; } catch { /* ignore */ }
          }
        }
        fastify.log.error(errInfo, '[/keys/pqxdh/one-time] failed');
        return reply.code(500).send({
          success: false,
          message: error instanceof Error ? error.message : 'Failed'
        });
      }
    },
  });

  // ==================== GET PREKEY BUNDLE ====================
  fastify.get('/keys/pqxdh/bundle/:userId/:deviceId', {
    preHandler: authenticate,
    config: { rateLimit: keysBundleRateLimit },
    handler: async (request, reply) => {
      try {
        const { userId, deviceId } = request.params as { userId: string; deviceId: string };

        // deviceId from URL can be either:
        // 1. Signal protocol deviceId (number as string, e.g. "119")
        // 2. Session deviceId (legacy, e.g. "dev_xxx")
        
        let sessionDeviceId: string | null = null;
        
        // Try to parse as Signal protocol deviceId (number)
        // iter66/ZAP: строгая валидация ФОРМОЙ, а не только диапазоном —
        // parseInt("1.5")→1 и parseInt("0x10")→0 тихо «пролезали», а
        // "999999999999999999999"→1e21 валил Prisma-валидацию Int32 → 500.
        // Сигнальный deviceId — только /^\d{1,10}$/ и в пределах Int32.
        const isStrictSignalId = /^\d{1,10}$/.test(deviceId);
        let signalDeviceId = -1;
        if (isStrictSignalId) {
          signalDeviceId = parseInt(deviceId, 10);
        }
        const isPlausibleSignalId = isStrictSignalId && signalDeviceId <= 0x7fffffff;
        if (isPlausibleSignalId) {
          // First, find the device by signalDeviceId
          const device = await prisma.device.findFirst({
            where: { 
              userId: userId,
              signalDeviceId: signalDeviceId,
              isActive: true,
            },
          });
          
          if (device) {
            sessionDeviceId = device.deviceId;
          }
        }
        
        // Fallback: check if deviceId is actually a session deviceId
        if (!sessionDeviceId) {
          const fallbackDevice = await prisma.device.findFirst({
            where: {
              userId: userId,
              deviceId: deviceId,
              isActive: true,
            },
          });
          
          if (fallbackDevice) {
            sessionDeviceId = fallbackDevice.deviceId;
          }
        }
        
        // Also check DeviceKeys directly (for cases where device record might be missing)
        if (!sessionDeviceId) {
          const directKeys = await prisma.deviceKeys.findUnique({
            where: { userId_deviceId: { userId, deviceId } },
          });
          if (directKeys) {
            sessionDeviceId = deviceId;
          }
        }
        
        if (!sessionDeviceId) {
          return reply.code(404).send({ success: false, message: 'Device not found' });
        }
        
        // Get keys using session deviceId
        const deviceKeys = await prisma.deviceKeys.findUnique({
          where: { userId_deviceId: { userId, deviceId: sessionDeviceId } },
          include: { pqLastResortPreKey: true },
        });

        if (!deviceKeys) {
          return reply.code(404).send({ success: false, message: 'Device keys not found' });
        }

        // RACE CONDITION FIX: Use atomic SELECT ... FOR UPDATE SKIP LOCKED
        // This prevents multiple concurrent requests from consuming the same prekey.
        // Without this, two parallel requests could read the same prekey before
        // either marks it as consumed, violating the one-time-use guarantee.
        const [ecPreKeyResult, pqPreKeyResult] = await prisma.$transaction(async (tx) => {
          // Atomically select and lock EC one-time prekey
          const ecRows = await tx.$queryRaw<Array<{ id: string; preKeyId: number; preKeyPub: string }>>`
            SELECT id, "preKeyId", "preKeyPub" FROM ec_one_time_prekeys
            WHERE "deviceKeysId" = ${deviceKeys.id} AND "consumedAt" IS NULL
            ORDER BY "createdAt" ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          `;
          
          let ecPreKey: { id: string; preKeyId: number; preKeyPub: string } | null = null;
          if (ecRows.length > 0 && ecRows[0]) {
            // Mark as consumed and return the key data
            await tx.$executeRaw`
              UPDATE ec_one_time_prekeys
              SET "consumedAt" = NOW()
              WHERE id = ${ecRows[0].id}
            `;
            ecPreKey = ecRows[0];
          }

          // Atomically select and lock PQ one-time prekey
          const pqRows = await tx.$queryRaw<Array<{ id: string; preKeyId: number; preKeyPub: string; preKeySig: string | null }>>`
            SELECT id, "preKeyId", "preKeyPub", "preKeySig" FROM pq_kem_one_time_prekeys
            WHERE "deviceKeysId" = ${deviceKeys.id} AND "consumedAt" IS NULL
            ORDER BY "createdAt" ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          `;
          
          let pqPreKey: { id: string; preKeyId: number; preKeyPub: string; preKeySig: string | null } | null = null;
          if (pqRows.length > 0 && pqRows[0]) {
            // Mark as consumed and return the key data
            await tx.$executeRaw`
              UPDATE pq_kem_one_time_prekeys
              SET "consumedAt" = NOW()
              WHERE id = ${pqRows[0].id}
            `;
            pqPreKey = pqRows[0];
          }

          return [ecPreKey, pqPreKey];
        });

        const bundle: {
          identityKeyPub: string;
          signedPreKey: { id: number; pub: string; sig: string };
          registrationId: number;
          pqLastResortPreKey?: { id: number; pub: string; sig: string };
          oneTimeEcPreKey?: { id: number; pub: string };
          oneTimePqPreKey?: { id: number; pub: string; sig: string | null };
        } = {
          identityKeyPub: deviceKeys.identityKeyPub,
          signedPreKey: {
            id: deviceKeys.signedPreKeyId,
            pub: deviceKeys.signedPreKeyPub,
            sig: deviceKeys.signedPreKeySig,
          },
          registrationId: deviceKeys.registrationId,
        };

        if (deviceKeys.pqLastResortPreKey) {
          bundle.pqLastResortPreKey = {
            id: deviceKeys.pqLastResortPreKey.preKeyId,
            pub: deviceKeys.pqLastResortPreKey.preKeyPub,
            sig: deviceKeys.pqLastResortPreKey.preKeySig,
          };
        }

        if (ecPreKeyResult) {
          bundle.oneTimeEcPreKey = {
            id: ecPreKeyResult.preKeyId,
            pub: ecPreKeyResult.preKeyPub,
          };
        }

        if (pqPreKeyResult) {
          bundle.oneTimePqPreKey = {
            id: pqPreKeyResult.preKeyId,
            pub: pqPreKeyResult.preKeyPub,
            sig: pqPreKeyResult.preKeySig,
          };
        }

        return { success: true, data: bundle };
      } catch (error) {
        fastify.log.error({ error });
        return reply.code(500).send({ success: false, message: 'Failed to get bundle' });
      }
    },
  });

  // ==================== GET KEYS STATUS ====================
  fastify.get('/keys/pqxdh/status/:userId', {
    preHandler: authenticate,
    handler: async (request) => {
      const { userId } = request.params as { userId: string };

      const devices = await prisma.deviceKeys.findMany({
        where: { userId },
        include: {
          ecOneTimePreKeys: { where: { consumedAt: null }, select: { id: true } },
          pqOneTimePreKeys: { where: { consumedAt: null }, select: { id: true } },
        },
      });

      const ecCount = devices.reduce((sum, d) => sum + d.ecOneTimePreKeys.length, 0);
      const pqCount = devices.reduce((sum, d) => sum + d.pqOneTimePreKeys.length, 0);

      return { success: true, data: { ecPreKeyCount: ecCount, pqPreKeyCount: pqCount } };
    },
  });

  // ==================== DISTRIBUTE SENDER KEY ====================
};

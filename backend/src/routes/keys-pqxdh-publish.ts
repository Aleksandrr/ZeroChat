/**
 * PQXDH identity/signed-prekey publication: POST /keys/pqxdh/publish.
 * Extracted from routes/keys.ts (RULES.md §1.11).
 */
import { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client.js';
import { authenticate } from '../middleware/auth.js';
import { keysPublishRateLimit, isPublicKey, isPqPublicKey } from './keys-helpers.js';
import {
  checkPublishPoP,
  verifyPreKeySignatureBase64,
} from '../services/identity-pop.js';

export const keysPqxdhPublishRoutes = async (fastify: FastifyInstance) => {
  // ==================== PUBLISH PREKEY BUNDLE ====================
  fastify.post('/keys/pqxdh/publish', {
    preHandler: authenticate,
    config: {
      rateLimit: keysPublishRateLimit,
    },
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        const jwtDeviceId = request.user!.deviceId;
        
        const {
          deviceId,
          registrationId,
          identityKeyPub,
          signedPreKey,
          pqLastResortPreKey,
          ecOneTimePreKeys,
          pqOneTimePreKeys,
          popSignature,
        } = request.body as {
          deviceId: string | number | null;
          registrationId: number;
          identityKeyPub: string;
          signedPreKey: { id: number; pub: string; sig: string };
          pqLastResortPreKey?: { id: number; pub: string; sig: string };
          ecOneTimePreKeys?: Array<{ id: number; pub: string }>;
          pqOneTimePreKeys?: Array<{ id: number; pub: string; sig: string }>;
          /** Identity PoP: XEdDSA(base64) over zc-pop-v1|userId|deviceId|identityKeyPub|signedPreKey.pub */
          popSignature?: string;
        };

        // Валидация входных данных - deviceId может быть null при новой регистрации
        if (!identityKeyPub || !signedPreKey) {
          return reply.code(400).send({
            success: false,
            message: 'Missing required fields: identityKeyPub, signedPreKey',
          });
        }

        // NOTE: jwtDeviceId (JWT session deviceId) and deviceId (Signal protocol deviceId) are DIFFERENT
        // jwtDeviceId = string "dev_xxx" for session tracking
        // deviceId = number (1-127) for Signal Protocol cryptography

        // SECURITY: JWT-based authentication only.
        // Previously required HMAC signature over request body, but the HMAC
        // master secret was bundled into the frontend (VITE_HMAC_SECRET) —
        // trivially recoverable from JS, so it provided no real protection
        // against a malicious authenticated user. It only blocked legitimate
        // prekey replenishment (U10/U11) by the client because the new
        // upload paths don't sign requests.
        //
        // Real protection comes from:
        //   1. JWT auth — only the device owner can publish their own keys.
        //   2. Identity key immutability (checked below) — once published,
        //      the identity key cannot be changed.
        //   3. Strict deviceId ownership check — `jwtDeviceId` must own
        //      the target `deviceId` in the `devices` table.
        //   4. Rate limiting (keysPublishRateLimit).
        // Replay attacks on key publication are low-impact: publishing the
        // same keys twice is idempotent for the server.

        // SECURITY: deviceId binding - if both are present, verify they belong to this user
        // Prevents users from submitting keys for other users' devices
        // NOTE: deviceId from payload is Signal protocol deviceId (number 1-127)
        // jwtDeviceId from JWT is session deviceId (string "dev_xxx")
        // We need to check against signalDeviceId in the database
        // Use session deviceId for DeviceKeys reference (defaults to jwtDeviceId)
        let sessionDeviceId = jwtDeviceId;
        let numericDeviceId: number | undefined = undefined;
        //
        // BUG #2 FIX: Previously the signalDeviceId write (update or create)
        // happened HERE, BEFORE the verifiedAt check below. A 403 response
        // did not roll it back, so an unverified device ended up with a
        // bound signalDeviceId (and could then pass the WS-auth
        // signalDeviceId !== null check — see Bug #3). We now DEFER the
        // write until AFTER the verifiedAt check, and execute it INSIDE
        // the $transaction that persists the keys, so it commits only
        // when the whole publish succeeds.
        type PendingSignalWrite =
          | { kind: 'none' }
          | { kind: 'update'; targetDeviceInternalId: string; newSignalId: number }
          | {
              kind: 'create';
              newDeviceId: string;
              newSignalId: number;
              name: string;
              type: 'WEB';
            };
        let pendingSignalWrite: PendingSignalWrite = { kind: 'none' };

        if (deviceId !== null && deviceId !== undefined && jwtDeviceId) {
          // For new device registration (deviceId >= 100), it's client-generated and allowed
          // For existing device updates, verify the device belongs to this user by signalDeviceId
          // iter66/ZAP: строгая валидация ФОРМОЙ (не только диапазоном):
          // parseInt("1.5")→1 и parseInt("0x10")→0 тихо «пролезали», а
          // "999999999999999999999"→1e21 валил Prisma Int32 → 500.
          // Число должно быть safe-integer, строка — только /^\d{1,10}$/.
          const rawDeviceId = String(deviceId);
          const numericShape =
            typeof deviceId === 'number'
              ? Number.isSafeInteger(deviceId) && deviceId >= 0
              : /^\d{1,10}$/.test(rawDeviceId);
          if (!numericShape) {
            return reply.code(400).send({
              success: false,
              message: 'Invalid deviceId: expected a small non-negative integer',
            });
          }
          numericDeviceId = typeof deviceId === 'number' ? deviceId : parseInt(rawDeviceId, 10);
          if (numericDeviceId > 0x7fffffff) {
            return reply.code(400).send({
              success: false,
              message: 'Invalid deviceId: expected a small non-negative integer',
            });
          }

          const existingDevice = await prisma.device.findFirst({
            where: {
              userId: userId,
              signalDeviceId: numericDeviceId,
            },
          });
          
          if (!existingDevice) {
            // BUGFIX: Check for KEY ROTATION scenario first
            // When JWT device already has a signalDeviceId and client publishes a different one
            // This means the client wiped IndexedDB and generated new keys
            const jwtDevice = await prisma.device.findFirst({
              where: { userId, deviceId: jwtDeviceId },
            });

            if (jwtDevice && jwtDevice.signalDeviceId !== null && jwtDevice.signalDeviceId !== numericDeviceId) {
              // KEY ROTATION: same JWT device, wiped IndexedDB → new signalDeviceId.
              // DEFER the update — execute it inside the $transaction below,
              // after the verifiedAt check.
              pendingSignalWrite = {
                kind: 'update',
                targetDeviceInternalId: jwtDevice.id,
                newSignalId: numericDeviceId,
              };
              sessionDeviceId = jwtDevice.deviceId;
              fastify.log.info({ 
                userId, 
                jwtDeviceId, 
                oldSignalDeviceId: jwtDevice.signalDeviceId, 
                newSignalDeviceId: numericDeviceId 
              }, '[Keys] Key rotation: deferred signalDeviceId update until verifiedAt check + transaction');

            } else if (jwtDevice && jwtDevice.signalDeviceId === null) {
              // Initial registration - device exists but signalDeviceId not yet set.
              // DEFER the update — execute it inside the $transaction below,
              // after the verifiedAt check.
              pendingSignalWrite = {
                kind: 'update',
                targetDeviceInternalId: jwtDevice.id,
                newSignalId: numericDeviceId,
              };
              sessionDeviceId = jwtDevice.deviceId;
              fastify.log.info({ 
                userId, 
                jwtDeviceId,
                signalDeviceId: numericDeviceId 
              }, '[Keys] Deferred signalDeviceId association until verifiedAt check + transaction');

            } else {
              // MULTI-DEVICE: Schedule creation of a new device entry for this
              // Signal deviceId. This supports Sesame protocol where each
              // client instance is a separate device.
              //
              // The actual create is DEFERRED to the $transaction below. Note:
              // the verifiedAt check below uses `sessionDeviceId` (which is
              // the to-be-created newDeviceId). Since that device doesn't
              // exist yet, the check returns 404 — i.e. multi-device key
              // publication for a not-yet-created device is now blocked
              // until the device goes through the device verification flow.
              // This is the correct behaviour per the spec: "new device →
              // require verification".
              const newSessionDeviceId = `dev_${crypto.randomUUID()}`;
              pendingSignalWrite = {
                kind: 'create',
                newDeviceId: newSessionDeviceId,
                newSignalId: numericDeviceId,
                name: 'Web Client',
                type: 'WEB',
              };
              sessionDeviceId = newSessionDeviceId;
              fastify.log.info({ 
                userId, 
                deviceId: newSessionDeviceId,
                signalDeviceId: numericDeviceId 
              }, '[Keys] Deferred new device creation until verifiedAt check + transaction (multi-device/Sesame scenario)');
            }
          } else {
            // Device exists with signalDeviceId, use its session deviceId
            sessionDeviceId = existingDevice.deviceId;
          }
        }

        // SECURITY: Проверяем что identityKeyPub это именно публичный ключ
        if (!isPublicKey(identityKeyPub)) {
          return reply.code(400).send({
            success: false,
            message: 'identityKeyPub must be a valid X25519 public key (33 bytes, 0x05 prefix)',
          });
        }

        // Signature validation is now done client-side (receiver validates)
        // Server stores keys but does not verify Signal signatures

        // SECURITY: signedPreKey — X25519-ключ, валидируем той же строгой
        // формой (33 байта + 0x05), что и identity/one-time ключи.
        // (mutation iter #67: раньше здесь стоял isValidPublicKey, который
        // принимает ЛЮБОЙ непустой base64 — проверка была декоративной.)

        if (!isPublicKey(signedPreKey.pub)) {
          return reply.code(400).send({
            success: false,
            message: 'signedPreKey.pub must be a valid X25519 public key (33 bytes, 0x05 prefix)',
          });
        }

        // ====================================================================
        // IDENTITY PROOF-OF-POSSESSION (feature directive 2026-12-23).
        // The old comment said "Signature validation is now done client-side
        // (receiver validates)" — that left the server accepting arbitrary
        // signature strings and registering identity keys the publisher does
        // NOT control (DoS/black-hole + TOFU poisoning for peers).
        // From now on the publisher must prove possession of the identity
        // PRIVATE key: (1) popSignature over the canonical challenge binds
        // userId + deviceId + identityKeyPub + SPK pub; (2) the SPK signature
        // itself is verified over the SPK public key bytes. Kyber prekey
        // signatures are verified below. Verification runs the exact same
        // libsignal WASM build the client signs with (XEd25519), via
        // services/identity-pop.ts.
        // ====================================================================
        const pop = checkPublishPoP({
          userId,
          deviceId,
          identityKeyPub,
          signedPreKey,
          popSignature,
        });
        if (!pop.ok) {
          fastify.log.warn({
            userId,
            deviceId,
            code: pop.code,
          }, '[Keys] PoP verification failed on /keys/pqxdh/publish');
          return reply.code(403).send({
            success: false,
            code: pop.code,
            message: pop.message,
          });
        }

        // PQ last-resort prekey: signature must verify over its public key
        // bytes with the identity key being published (empirical format:
        // generateKyberPreKey signs exactly public_key).
        if (pqLastResortPreKey) {
          if (!isPqPublicKey(pqLastResortPreKey.pub)) {
            return reply.code(400).send({
              success: false,
              message: 'pqLastResortPreKey.pub must be a valid Kyber public key',
            });
          }
          if (
            !verifyPreKeySignatureBase64(
              identityKeyPub,
              pqLastResortPreKey.pub,
              pqLastResortPreKey.sig,
            )
          ) {
            return reply.code(403).send({
              success: false,
              code: 'PQ_LAST_RESORT_SIGNATURE_INVALID',
              message: 'pqLastResortPreKey.sig does not verify against the published identity key',
            });
          }
        }

        // PQ one-time prekeys: same signature discipline, verified BEFORE
        // the transaction so a bad key never touches the pool.
        if (pqOneTimePreKeys && pqOneTimePreKeys.length > 0) {
          for (const pk of pqOneTimePreKeys) {
            if (!isPqPublicKey(pk.pub)) {
              return reply.code(400).send({
                success: false,
                message: 'Invalid PQ one-time prekey: not a public key',
              });
            }
            if (!verifyPreKeySignatureBase64(identityKeyPub, pk.pub, pk.sig)) {
              return reply.code(403).send({
                success: false,
                code: 'PQ_SIGNATURE_INVALID',
                message: 'pqOneTimePreKeys.sig does not verify against the published identity key',
              });
            }
          }
        }

        // deviceId может быть null при новой регистрации - используем sessionDeviceId (из Device.deviceId)
        const effectiveDeviceId = sessionDeviceId || jwtDeviceId || 'default';

        // SECURITY: Проверка верификации устройства
        // Публикация ключей разрешена ТОЛЬКО для верифицированных устройств
        const device = await prisma.device.findFirst({
          where: {
            deviceId: effectiveDeviceId,
            userId: userId,
            isActive: true,
          },
          select: {
            verifiedAt: true,
          },
        });

        if (!device) {
          return reply.code(404).send({
            success: false,
            message: 'Device not found',
          });
        }

        // Запрещаем если устройство не верифицировано
        if (!device.verifiedAt) {
          fastify.log.warn({
            userId,
            deviceId: effectiveDeviceId,
            verifiedAt: device.verifiedAt,
          }, '[Keys] Unverified device attempted to publish keys');
          
          return reply.code(403).send({
            success: false,
            message: 'Device verification required to publish Signal keys. Please verify this device first via /devices/:id/verify.',
          });
        }

        await prisma.$transaction(async (tx) => {
          // BUG #2 FIX: Execute the deferred signalDeviceId write HERE,
          // inside the transaction and AFTER the verifiedAt check above.
          // This makes the signalDeviceId binding atomic with the key
          // writes — if anything below throws, the binding is rolled
          // back too, so an unverified/partial state can't persist.
          if (pendingSignalWrite.kind === 'update') {
            try {
              await tx.device.update({
                where: { id: pendingSignalWrite.targetDeviceInternalId },
                data: { signalDeviceId: pendingSignalWrite.newSignalId },
              });
            } catch (err) {
              if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
                throw new Error(`SIGNAL_DEVICE_ID_CONFLICT: signalDeviceId ${pendingSignalWrite.newSignalId} already in use for this user. Choose a different device ID.`, { cause: err });
              }
              throw err;
            }
          } else if (pendingSignalWrite.kind === 'create') {
            try {
              await tx.device.create({
                data: {
                  deviceId: pendingSignalWrite.newDeviceId,
                  signalDeviceId: pendingSignalWrite.newSignalId,
                  userId: userId,
                  name: pendingSignalWrite.name,
                  type: pendingSignalWrite.type,
                  isActive: true,
                  lastSeen: new Date(),
                },
              });
            } catch (err) {
              if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
                throw new Error(`SIGNAL_DEVICE_ID_CONFLICT: signalDeviceId ${pendingSignalWrite.newSignalId} already in use for this user. Choose a different device ID.`, { cause: err });
              }
              throw err;
            }
          }

          // Проверяем существующие ключи
          const existing = await tx.deviceKeys.findUnique({
            where: { userId_deviceId: { userId, deviceId: effectiveDeviceId } },
          });

          // SECURITY: Если уже есть ключи, identity key нельзя изменить
          if (existing && existing.identityKeyPub !== identityKeyPub) {
            throw new Error('Cannot change identity key once established');
          }

          const deviceKeys = await tx.deviceKeys.upsert({
            where: {
              userId_deviceId: { userId, deviceId: effectiveDeviceId },
            },
            create: {
              userId,
              deviceId: effectiveDeviceId,
              registrationId,
              identityKeyPub,
              signedPreKeyId: signedPreKey.id,
              signedPreKeyPub: signedPreKey.pub,
              signedPreKeySig: signedPreKey.sig,
            },
            update: {
              registrationId,
              // identityKeyPub не обновляем - он immutable после установки
              signedPreKeyId: signedPreKey.id,
              signedPreKeyPub: signedPreKey.pub,
              signedPreKeySig: signedPreKey.sig,
            },
          });

          // Удаляем старые one-time prekeys
          await tx.oneTimePreKey.deleteMany({
            where: { deviceKeysId: deviceKeys.id },
          });
          await tx.pqOneTimePreKey.deleteMany({
            where: { deviceKeysId: deviceKeys.id },
          });

          // Валидация и добавление EC one-time prekeys
          if (ecOneTimePreKeys && ecOneTimePreKeys.length > 0) {
            for (const pk of ecOneTimePreKeys) {
              if (!isPublicKey(pk.pub)) {
                throw new Error('Invalid EC one-time prekey: not a public key');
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

          // Валидация и добавление PQ one-time prekeys
          if (pqOneTimePreKeys && pqOneTimePreKeys.length > 0) {
            for (const pk of pqOneTimePreKeys) {
              if (!isPqPublicKey(pk.pub)) {
                throw new Error('Invalid PQ one-time prekey: not a public key');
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

          // Обновляем PQ last resort prekey
          if (pqLastResortPreKey) {
            await tx.pqLastResortPreKey.upsert({
              where: { deviceKeysId: deviceKeys.id },
              create: {
                deviceKeysId: deviceKeys.id,
                preKeyId: pqLastResortPreKey.id,
                preKeyPub: pqLastResortPreKey.pub,
                preKeySig: pqLastResortPreKey.sig,
              },
              update: {
                preKeyId: pqLastResortPreKey.id,
                preKeyPub: pqLastResortPreKey.pub,
                preKeySig: pqLastResortPreKey.sig,
              },
            });
          }
        });

        // Return response with new deviceId if created
        const response: {
          success: boolean;
          message: string;
          newDeviceId?: string;
          signalDeviceId?: number;
        } = {
          success: true,
          message: 'Prekey bundle published successfully',
        };
        
        // If we created a new device (multi-device scenario), return the new deviceId
        // Client should use this to get a new JWT with the correct deviceId
        if (sessionDeviceId && sessionDeviceId !== jwtDeviceId && numericDeviceId !== undefined) {
          response.newDeviceId = sessionDeviceId;
          response.signalDeviceId = numericDeviceId;
        }
        
        return response;
      } catch (error) {
        // Handle the deferred SIGNAL_DEVICE_ID_CONFLICT thrown from inside
        // the $transaction (Bug #2 fix). Previously this was a 409 returned
        // directly from the pre-transaction write path; we now surface the
        // same status code so existing clients/tests keep working.
        if (error instanceof Error && error.message.startsWith('SIGNAL_DEVICE_ID_CONFLICT:')) {
          return reply.code(409).send({
            success: false,
            message: error.message.replace(/^SIGNAL_DEVICE_ID_CONFLICT:\s*/, ''),
            code: 'SIGNAL_DEVICE_ID_CONFLICT',
          });
        }
        fastify.log.error({ error: 'Failed to publish prekey bundle', details: error });
        return reply.code(500).send({
          success: false,
          message: error instanceof Error ? error.message : 'Failed to publish prekey bundle',
        });
      }
    },
  });

  // ==================== PUBLISH ONE-TIME PREKEYS ====================
};

/**
 * Calls Routes — LiveKit SFU access for UNIFIED calls (1:1 + group).
 *
 *   POST /api/calls/livekit/token   → mint a room-join token (member-only)
 *
 *   (GET /api/calls/livekit/active удалён — директива «вычищаем лишнее
 *    api», #63: ни одного вызова из UI — опоздавшие узнают о звонке из
 *    WS-событий группового звонка.)
 *
 * Tokens carry the ZeroChat userId as the LiveKit identity, so the SFU
 * layer, the WS signaling layer and the UI all agree on participant
 * identity. Room names are derived from the chatId: `groupcall_<chatId>`
 * (cuid ids are [a-zA-Z0-9], safe for LiveKit room naming).
 *
 * UNIFIED ENGINE: tokens are minted for members of GROUP and PRIVATE
 * chats alike — 1:1 calls ride the same LiveKit rooms.
 *
 * SECURITY: a token is only minted for an authenticated member of that
 * chat — the room is unguessable, but membership is the real gate.
 *
 * E2EE MEDIA STATUS (honest): group calls arm ExternalE2EEKeyProvider
 * (SFrame insertable streams) — the SFU forwards encrypted frames it
 * cannot decrypt, and the room key is distributed through the
 * Signal-encrypted chat message content, never through this server.
 * 1:1 calls (POST /api/calls/token) do NOT arm E2EE yet — the media is
 * DTLS-SRTP between client and SFU only (see docs/livekit-migration.md,
 * "Модель доверия"). Arming the 1:1 path is a tracked follow-up.
 */

import { FastifyInstance } from 'fastify';
import { AccessToken } from 'livekit-server-sdk';
import { authenticate } from '../middleware/auth.js';
import { config } from '../config/index.js';
import { prisma } from '../prisma/client.js';
import {
  createCallToken,
  resolveLiveKitCredentials,
} from '../services/livekit.js';
import {
  getCall,
  isCallParticipant,
  sweepStaleCalls,
  touchCall,
} from '../ws/call-registry.js';

export async function callRoutes(fastify: FastifyInstance): Promise<void> {
  // ==================== Token ====================

  fastify.post('/calls/livekit/token', {
    preHandler: authenticate,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['chatId'],
        properties: {
          chatId: { type: 'string', minLength: 1 },
        },
      },
    },
  }, async (request, reply) => {
    if (!config.livekit.enabled) {
      return reply.code(503).send({
        success: false,
        error: 'LIVEKIT_NOT_CONFIGURED',
        message: 'LiveKit is not configured on this server (LIVEKIT_API_KEY / LIVEKIT_API_SECRET)',
      });
    }

    const { chatId } = request.body as { chatId: string };
    const userId = request.user!.userId;

    // Membership + chat-type check in one query (GROUP and PRIVATE only).
    const membership = await prisma.chatUser.findFirst({
      where: { chatId, userId },
      select: { chat: { select: { type: true } } },
    });
    if (!membership || (membership.chat.type !== 'GROUP' && membership.chat.type !== 'PRIVATE')) {
      return reply.code(403).send({
        success: false,
        error: 'NOT_A_CHAT_MEMBER',
        message: 'LiveKit tokens are only issued to members of the chat',
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true },
    });

    const room = `groupcall_${chatId}`;
    const token = new AccessToken(config.livekit.apiKey!, config.livekit.apiSecret!, {
      identity: userId,
      name: user?.username ?? userId,
      // Room-scoped grants: join, publish and subscribe, data channel on.
      // canPublishData powers future in-call messaging / reactions.
      ttl: config.livekit.tokenTtl,
    });
    token.addGrant({
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    return {
      success: true,
      data: {
        token: await token.toJwt(),
        url: config.livekit.url,
        room,
      },
    };
  });

  // ==================== 1:1 call token (registry-gated) ====================
  // Reconstructed per calls.integration.test.ts (the tracked final was lost
  // in the wave-4 wipe). A token is minted ONLY for the caller/recipient of
  // a call registered by call_offer (ws/call-registry.ts); outsiders and
  // missing calls get the SAME 404 so the call's existence is not disclosed.
  // Env is resolved at CALL time (tests flip LIVEKIT_* without re-imports).

  fastify.post('/calls/token', {
    preHandler: authenticate,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['callId'],
        properties: {
          callId: { type: 'string', minLength: 1 },
        },
      },
    },
  }, async (request, reply) => {
    const creds = resolveLiveKitCredentials();
    if (!creds) {
      return reply.code(503).send({
        success: false,
        code: 'LIVEKIT_NOT_CONFIGURED',
        message: 'LiveKit is not configured on this server (LIVEKIT_API_KEY / LIVEKIT_API_SECRET)',
      });
    }

    const { callId } = request.body as { callId: string };
    const userId = request.user!.userId;
    const deviceId = String(request.user!.deviceId ?? '');

    sweepStaleCalls();

    // Masking: a non-participant probing a real callId learns nothing.
    const registered = getCall(callId);
    if (!registered || !isCallParticipant(callId, userId)) {
      return reply.code(404).send({
        success: false,
        code: 'CALL_NOT_FOUND',
        message: 'Call not found',
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, displayName: true },
    });

    const identity = `${userId}__${deviceId}`;
    const grant = await createCallToken({
      callId,
      identity,
      userId,
      displayName: user?.displayName ?? user?.username ?? userId,
      callType: registered.callType,
      creds,
    });

    // Token issued — extend the reconnect window for this call.
    touchCall(callId);

    return {
      success: true,
      data: {
        token: grant.token,
        url: grant.url,
        roomName: grant.roomName,
        identity,
        callType: registered.callType,
      },
    };
  });
}

/**
 * Media Routes — E2EE attachment streaming channel (audit rec. P1-2).
 *
 *   POST   /api/media        — stream-upload an opaque encrypted blob
 *   GET    /api/media/:id    — stream the blob back (owner or chat participant)
 *   DELETE /api/media/:id    — owner-only removal
 *
 * Wire format: raw `application/octet-stream` bodies (no base64, no JSON
 * envelope). Custom headers carry the metadata the server needs:
 *   x-media-size    (required) declared ciphertext size in bytes
 *   x-media-sha256  (optional) hex SHA-256 of the ciphertext
 *   x-media-type    (optional) opaque hint stored for diagnostics only
 *
 * SECURITY NOTES
 *   - The body is NEVER buffered or parsed: a pass-through content-type
 *     parser hands the raw stream to the service, which streams to disk
 *     with flat memory and aborts on cap overflow.
 *   - `x-media-type` is echoed back as an opaque header on download. It is
 *     never used in Content-Disposition (no header-injection surface) —
 *     clients take the real fileName/mime from the decrypted message.
 *   - Errors carry structured codes; 5xx internals never leak paths.
 */

import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Readable } from 'stream';

import { authenticate } from '../middleware/auth.js';
import {
  MEDIA_MAX_SIZE,
  MediaError,
  openMediaDownload,
  streamUploadMedia,
} from '../services/media.js';
import { recordMediaDelivery } from '../services/media-relay.js';

const MEDIA_CT = 'application/octet-stream';

export async function mediaRoutes(fastify: FastifyInstance): Promise<void> {
  // All media routes require a valid JWT.
  fastify.addHook('preHandler', authenticate);

  /**
   * Pass-through content-type parser: hands the raw request stream to the
   * handler untouched. This is the documented Fastify mechanism for
   * streaming bodies; nothing is buffered in memory.
   */
  fastify.addContentTypeParser(MEDIA_CT, (_request: FastifyRequest, payload: Readable, done: (err: Error | null, body?: unknown) => void) => {
    done(null, payload);
  });

  /**
   * Helper: map MediaError to a structured JSON response.
   */
  function sendMediaError(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof MediaError) {
      const headers: Record<string, string> = {};
      if (error.code === 'MEDIA_RATE_LIMIT') {
        // Conservative static hint; the precise Redis TTL stays internal.
        headers['retry-after'] = '60';
      }
      return reply.code(error.statusCode).headers(headers).send({
        success: false,
        code: error.code,
        message: error.message,
      });
    }
    return reply.code(500).send({
      success: false,
      code: 'MEDIA_INTERNAL',
      message: 'Internal Server Error',
    });
  }

  /** Read the declared size from headers (x-media-size wins over content-length). */
  function declaredSizeFrom(request: FastifyRequest): number | null {
    const raw =
      (request.headers['x-media-size'] as string | string[] | undefined) ??
      (request.headers['content-length'] as string | string[] | undefined);
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const size = Number(value);
    return Number.isSafeInteger(size) ? size : null;
  }

  // ==================== UPLOAD ====================

  fastify.post('/media', {
    // Room for the raw body + tolerance headroom; the streaming layer
    // enforces the real cap (110% of the 100 MB limit).
    bodyLimit: Math.ceil(MEDIA_MAX_SIZE * 1.1) + 1024,
    config: {
      // Dedicated per-IP route bucket on top of the global limiter; the
      // byte/minute semantics live in the service (Redis, per user).
      rateLimit: {
        max: 30,
        timeWindow: 60 * 1000,
        keyGenerator: (request: FastifyRequest) => `${request.ip}:media-upload`,
      },
    },
    handler: async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const userId = request.user?.userId;
        if (!userId) {
          return reply.code(401).send({ success: false, code: 'UNAUTHORIZED', message: 'Unauthorized' });
        }

        const contentType = request.headers['content-type'];
        if (contentType && !contentType.startsWith(MEDIA_CT)) {
          return reply.code(415).send({
            success: false,
            code: 'MEDIA_UNSUPPORTED_MEDIA_TYPE',
            message: `Content-Type must be ${MEDIA_CT}`,
          });
        }

        const declaredSize = declaredSizeFrom(request);
        if (declaredSize === null) {
          return reply.code(400).send({
            success: false,
            code: 'MEDIA_SIZE_REQUIRED',
            message: 'x-media-size (or content-length) is required',
          });
        }

        const declaredSha256Header = request.headers['x-media-sha256'];
        const declaredSha256 = Array.isArray(declaredSha256Header)
          ? declaredSha256Header[0]
          : declaredSha256Header;

        const mimeTypeHeader = request.headers['x-media-type'];
        const mimeType = Array.isArray(mimeTypeHeader) ? mimeTypeHeader[0] : mimeTypeHeader;

        const result = await streamUploadMedia(userId, request.body as Readable, {
          declaredSize,
          declaredSha256: declaredSha256 || undefined,
          mimeType: mimeType || undefined,
        });

        return reply.code(201).send({
          success: true,
          data: {
            mediaId: result.mediaId,
            size: result.size,
            sha256: result.sha256,
          },
        });
      } catch (error) {
        return sendMediaError(reply, error);
      }
    },
  });

  // ==================== DOWNLOAD ====================

  fastify.get<{ Params: { mediaId: string } }>('/media/:mediaId', {
    // Downloads stream from disk; the app-level authz runs first.
    config: {
      rateLimit: {
        max: 120,
        timeWindow: 60 * 1000,
        keyGenerator: (request: FastifyRequest) => `${request.ip}:media-download`,
      },
    },
    handler: async (request: FastifyRequest<{ Params: { mediaId: string } }>, reply: FastifyReply) => {
      try {
        const userId = request.user?.userId;
        if (!userId) {
          return reply.code(401).send({ success: false, code: 'UNAUTHORIZED', message: 'Unauthorized' });
        }

        const { mediaId } = request.params;
        if (!/^[a-zA-Z0-9]{20,40}$/.test(mediaId)) {
          return reply.code(404).send({ success: false, code: 'MEDIA_NOT_FOUND', message: 'Media object not found' });
        }

        const media = await openMediaDownload(mediaId, userId);

        // Relay delivery tracking (owner directive 2026-09-19): once the
        // response has fully flushed, this device owes the server nothing
        // anymore. When the LAST required device is served, the blob is
        // dropped server-side. 'finish' never fires on aborted streams.
        const deviceId = request.user?.deviceId;
        if (deviceId) {
          reply.raw.once('finish', () => {
            void recordMediaDelivery(mediaId, userId, deviceId);
          });
        }

        // Opaque transport headers — the real filename/mime live inside the
        // E2EE message; never echo user input into headers.
        reply.header('content-type', MEDIA_CT);
        reply.header('content-length', media.size);
        reply.header('x-media-sha256', media.sha256);
        reply.header('content-disposition', 'attachment');
        reply.header('cache-control', 'private, max-age=86400');
        return reply.send(media.stream);
      } catch (error) {
        return sendMediaError(reply, error);
      }
    },
  });

  // DELETE /media/:mediaId удалён (#63): ни одного вызова из UI — релей
  // сам дропает блобы по delivery-трекингу и TTL-свипу.
}

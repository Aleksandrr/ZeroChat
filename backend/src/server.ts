import 'dotenv/config';
import Fastify, { FastifyError } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { healthRoutes } from './routes/health.js';
import { authRoutes } from './routes/auth.js';
import { keysRoutes } from './routes/keys.js';
import { usersRoutes } from './routes/users.js';
import { chatRoutes } from './routes/chats.js';
import { deviceRoutes } from './routes/devices.js';
import { ensureMediaStorage } from './services/media.js';
import { startMediaRelaySweeper, stopMediaRelaySweeper, sweepExpiredMedia } from './services/media-relay.js';
import { mediaRoutes } from './routes/media.js';
import { callRoutes } from './routes/calls.js';
import { closeAllWebSocketConnections, setupWebSocketRoutes } from './ws/index.js';
import { config } from './config/index.js';
import { getRedisClient, closeRedis } from './redis/client.js';
import promClient from 'prom-client';
import { checkProductionSecrets } from './utils/secrets-check.js';
import { resolveAllowedOrigins, isOriginAllowed } from './utils/origins.js';

// Fail-fast on missing/weak secrets in production. In dev/test this
// is a no-op so local servers keep using the documented fallbacks.
checkProductionSecrets();

/**
 * SECURITY: Cookie signing secret.
 *
 * In development we keep a fallback so local servers boot without
 * extra env configuration. In production the secret MUST be set
 * (and ≥ 32 chars — `checkProductionSecrets()` enforces this on
 * startup). If we somehow reach this line in production without
 * the env var, we throw rather than signing cookies with a
 * well-known default.
 */
function resolveCookieSecret(): string {
  const val = process.env['COOKIE_SECRET'];
  if (val) return val;
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('COOKIE_SECRET must be set in production');
  }
  return 'your-cookie-secret-change-in-production';
}

const COOKIE_SECRET = resolveCookieSecret();

/**
 * Resolve the `trustProxy` option from the TRUST_PROXY env var.
 *
 * Behind a reverse proxy (nginx, Cloudflare, …) `request.ip` is the proxy's
 * address unless Fastify is told to trust `X-Forwarded-For`. Without this,
 * every client shares a single rate-limit bucket (e.g. 10 login attempts
 * per hour for the entire user base) and one attacker can DoS everyone.
 *
 * Accepted values:
 *   - `true`              — trust any proxy (only if the instance is only
 *                           reachable via the proxy)
 *   - a number            — number of trusted hops
 *   - comma-separated list — proxy IPs / CIDRs
 *
 * NOTE: Fastify's typings do not include the runtime-supported `number`
 * form in `trustProxy`, so a hop count is expressed as the equivalent
 * `TrustProxyFunction` `(ip, hop) => hop <= n`.
 */
function resolveTrustProxy(): boolean | string | string[] | ((ip: string, hop: number) => boolean) {
  const raw = process.env['TRUST_PROXY'];
  if (!raw) return false;
  if (raw === 'true') return true;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    return (_ip: string, hop: number) => hop <= hops;
  }
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

const fastify = Fastify({
  trustProxy: resolveTrustProxy(),
  logger: {
    level: 'info',
    transport: {
      target: 'pino-pretty',
      options: {
        translateTime: 'HH:MM:ss Z',
        ignore: 'pid,hostname',
      },
    },
  },
});

async function buildServer() {
  // Register CORS plugin
  // NOTE: @fastify/cors only allows GET, HEAD, POST by default —
  // DELETE/PATCH/PUT must be listed explicitly in `methods`.
  //
  // Strict by default: anything that is not explicitly development/test
  // gets production behaviour. A forgotten NODE_ENV must not silently enable
  // dev CORS (`*` + credentials), disable the CSRF origin check, or unlock
  // dev fallback secrets.
  const isDev = ['development', 'test'].includes(process.env['NODE_ENV'] ?? '');
  // Multiple allowed origins: FRONTEND_URL may be a comma-separated list
  // (localhost + LAN IP(s) + production domain — see utils/origins.ts).
  // deploy.sh fills this automatically; /api/health reports the parsed list.
  const allowedOrigins = resolveAllowedOrigins();
  const corsOrigin = isDev ? true : allowedOrigins;
  
  await fastify.register(cors, {
    origin: corsOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Timestamp', 'X-Device-Id', 'X-HMAC-Signature', 'X-Signature'],
  });

  // Register Cookie plugin
  await fastify.register(cookie, {
    secret: COOKIE_SECRET,
  });

  // Register WebSocket plugin
  // C8: enforce an explicit `maxPayload` so a single malicious client
  // cannot OOM the server with a multi-GB WS frame.
  //
  // SECURITY (audit rec. P1-2): the cap is 25 MB (config.websocket.
  // wsMaxPayload), not the historical 150 MB. Large attachments no
  // longer travel inside WS frames — they stream through POST /api/media
  // and are referenced by mediaId inside the encrypted message JSON.
  // Inline base64 remains only for small attachments (the frontend
  // switches to streaming above a threshold and accounts for the
  // multi-device fan-out budget), so 25 MB leaves ample headroom while
  // cutting the JSON.parse memory amplitude from hundreds of MB to tens.
  await fastify.register(websocket, {
    options: {
      maxPayload: config.websocket.wsMaxPayload,
    },
  });

  // Register Multipart plugin with security limits
  // Prevents DoS via large file uploads
  await fastify.register(multipart, {
    limits: {
      fileSize: 10 * 1024 * 1024, // 10 MB max file size
      files: 5,                    // Max 5 files per request
      fieldSize: 1024 * 1024,      // 1 MB max field size
      fields: 10,                  // Max 10 non-file fields
      headerPairs: 20,             // Max 20 header pairs
    },
  });

  // Register Security Headers (Helmet)
  // C9: enable a strict Content Security Policy. CSP applies only to
  // backend-served HTML; the WebSocket gateway and JSON APIs are not
  // affected. The directives below allow:
  //   - WebSocket + fetch via `connect-src 'self' blob:'`
  //     (iter66/ZAP: схемные ws:/wss: убраны — они разрешали WS с любым хостом;
  //     same-origin ws:// покрывается 'self' по CSP3, blob: для object-URL медиа)
  //   - signal-wasm + воркеры: `script-src 'self' 'wasm-unsafe-eval'` и `worker-src 'self' blob:`
  //   - avatar/image attachments via `img-src 'self' data: blob:`
  //   - voice/video messages via `media-src 'self' blob:`
  //   - Tailwind/shadcn inline styles via `style-src 'self' 'unsafe-inline'`
  //   - clickjacking protection via `frame-ancestors 'none'`
  // If the frontend is served by nginx, the same CSP should be
  // duplicated there — but enabling it on the backend is correct
  // for dev (where the backend serves the frontend) and for any
  // backend-rendered error pages.
  await fastify.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", 'blob:'],            // same-origin WS + fetch (iter66: убраны схемные ws:/wss:)
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"], // signal-wasm
        workerSrc: ["'self'", 'blob:'],               // signal/ffmpeg workers
        imgSrc: ["'self'", 'data:', 'blob:'],        // avatars, image attachments
        mediaSrc: ["'self'", 'blob:'],               // voice/video messages
        styleSrc: ["'self'", "'unsafe-inline'"],     // Tailwind + shadcn
        fontSrc: ["'self'", 'data:'],
        frameAncestors: ["'none'"],                  // clickjacking protection
        baseUri: ["'self'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],                       // no Flash/Java
      },
    },
    crossOriginEmbedderPolicy: false, // может ломать embeds — оставить false
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });

  // Register Rate Limiting (global)
  // Use Redis for distributed rate limiting if configured.
  // RATE_LIMIT_MAX / RATE_LIMIT_WINDOW_MS allow tests to raise the limits
  // (all requests originate from 127.0.0.1 there, sharing one bucket).
  const globalRateLimitMax = parseInt(process.env['RATE_LIMIT_MAX'] || '100', 10);
  const globalRateLimitWindowMs = parseInt(process.env['RATE_LIMIT_WINDOW_MS'] || '60000', 10);
  const redisClient = getRedisClient();
  await fastify.register(rateLimit, {
    global: true,
    max: globalRateLimitMax,
    timeWindow: globalRateLimitWindowMs,
    keyGenerator: (request) => {
      // Для /api/auth/* использовать IP + endpoint для более строгого ограничения
      if (request.url.startsWith('/api/auth/')) {
        return `${request.ip}:${request.url}`;
      }
      return request.ip || 'unknown';
    },
    skipOnError: true, // Continue if Redis is unavailable
    redis: redisClient || undefined, // Use Redis if available
    nameSpace: 'zerochat:ratelimit:',
    addHeadersOnExceeding: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
    },
  });

  // CSRF Protection - Origin validation for state-changing methods
  // Additional protection beyond SameSite cookies
  // В development режиме отключаем строгую проверку origin
  fastify.addHook('preHandler', async (request, reply) => {
    // Skip CSRF check in development mode
    if (isDev) {
      return;
    }

    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(request.method)) {
      const origin = request.headers.origin;

      // Allow requests without Origin header (e.g., from mobile apps, curl)
      // But if Origin is present, it must be allowed
      if (origin && !isOriginAllowed(origin, allowedOrigins, request.headers.host)) {
        request.log.warn(
          {
            event: 'csrf_origin_mismatch',
            receivedOrigin: origin,
            allowedOrigins,
          },
          'CSRF origin mismatch',
        );
        return reply.code(403).send({
          success: false,
          message: 'CSRF origin mismatch',
          // Ops-friendly diagnostics: the response itself says WHAT is
          // allowed, so the fix (add the origin to FRONTEND_URL) is obvious.
          // Origins are public by design (CORS sends them on every legit
          // request) — no information disclosure here.
          receivedOrigin: origin,
          allowedOrigins,
        });
      }
    }
  });

  // WebSocket handler with proper authentication
  // MUST be called BEFORE other routes to ensure wsManager is available on root instance
  await setupWebSocketRoutes(fastify);

  // Register routes
  await fastify.register(healthRoutes, { prefix: '/api' });
  await fastify.register(authRoutes, { prefix: '/api/auth' });
  await fastify.register(keysRoutes, { prefix: '/api' });
  await fastify.register(usersRoutes, { prefix: '/api' });
  await fastify.register(chatRoutes, { prefix: '/api' });
  await fastify.register(deviceRoutes, { prefix: '/api' });
  await fastify.register(mediaRoutes, { prefix: '/api' });
  await fastify.register(callRoutes, { prefix: '/api' });

  // Prometheus metrics endpoint — protected by METRICS_TOKEN or Bearer JWT
  if (process.env['ENABLE_METRICS'] === 'true') {
    fastify.get('/metrics', async (request, reply) => {
      // Auth: either METRICS_TOKEN env var or a valid JWT access token
      const metricsToken = process.env['METRICS_TOKEN'];
      if (metricsToken) {
        const authHeader = request.headers.authorization;
        if (authHeader !== `Bearer ${metricsToken}`) {
          return reply.code(401).send({ error: 'Unauthorized' });
        }
      } else {
        // Fall back to JWT auth
        const authHeader = request.headers.authorization;
        if (!authHeader?.startsWith('Bearer ')) {
          return reply.code(401).send({ error: 'Unauthorized' });
        }
        try {
          const { verifyAccessToken } = await import('./utils/jwt.js');
          verifyAccessToken(authHeader.substring(7));
        } catch {
          return reply.code(401).send({ error: 'Invalid token' });
        }
      }
      try {
        reply.header('Content-Type', promClient.register.contentType);
        return await promClient.register.metrics();
      } catch (err) {
        request.log.error(err);
        return reply.code(500).send({ error: 'Failed to generate metrics' });
      }
    });
  }

  // Error handling
  // Uses the error's own status code when present (FastifyError.statusCode,
  // ChatError.statusCode, ZodError, rate-limit 429 …). 5xx messages are
  // never leaked to the client — raw Prisma/driver messages can disclose
  // schema details.
  fastify.setErrorHandler((error: unknown, request, reply) => {
    const statusCode =
      (error as FastifyError).statusCode ??
      (error as { status?: number }).status ??
      (error as { statusCode?: number }).statusCode ??
      500;

    request.log.error({ err: error, statusCode }, 'request failed');

    const message =
      statusCode >= 500
        ? 'Internal Server Error'
        : error instanceof Error
          ? error.message
          : 'Request failed';

    if (!reply.sent) {
      reply.code(statusCode).send({
        error: statusCode >= 500 ? 'Internal Server Error' : 'Error',
        message,
        statusCode,
      });
    }
  });

  // 404 handler
  fastify.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      error: 'Not Found',
      message: `Route ${request.url} not found`,
    });
  });

  return fastify;
}

// Exported for integration tests (fastify.inject). When imported under
// Vitest (VITEST env var is set automatically) we must NOT bind a port —
// the test suite builds its own instances.
export { buildServer };

async function start() {
  try {
    const server = await buildServer();

    // When USE_PGLITE=true (or no DATABASE_URL), the Prisma client must
    // be booted asynchronously before we accept requests.
    const { ensurePrisma } = await import('./prisma/client.js');
    await ensurePrisma();

    const port = parseInt(process.env['PORT'] || '3001', 10);
    const host = process.env['HOST'] || '0.0.0.0';

    await server.listen({ port, host });
    console.info(`Server listening on http://${host}:${port}`);

    // Avatar at-rest: one-time idempotent sweep encrypting legacy plaintext
    // User.avatar / Chat.avatar rows (owner directive 2026-09-21). Fire and
    // forget — failures are logged inside and never block serving traffic.
    const { backfillAvatarEncryption } = await import('./services/avatar-at-rest.js');
    void backfillAvatarEncryption().catch(() => undefined);

    // E2EE media RELAY storage root (uploads/media by default; docker mounts
    // a dedicated volume there). The server is a transit relay, not
    // permanent storage — see services/media.ts.
    await ensureMediaStorage();
    // Relay hygiene: sweep expired blobs at boot + hourly.
    const sweep = await sweepExpiredMedia();
    if (sweep.expired + sweep.unlinked + sweep.tmp + sweep.errors > 0) {
      console.info(
        `[media-relay] boot sweep: ${sweep.expired} expired, ${sweep.unlinked} unlinked, ${sweep.tmp} tmp, ${sweep.errors} errors`,
      );
    }
    startMediaRelaySweeper();
    
    // Initialize Redis connection if configured
    const redisClient = getRedisClient();
    if (redisClient) {
      console.info('[Server] Redis client initialized');
    }
    
    // Graceful shutdown
    const gracefulShutdown = async (signal: string) => {
      console.info(`Received ${signal}, shutting down gracefully...`);
      stopMediaRelaySweeper();
      const { stopScheduledMessageSweeper } = await import('./services/scheduled-messages.js');
      stopScheduledMessageSweeper();
      // WS-сокеты — ПЕРВЫМИ: fastify.close() бесконечно ждёт
      // upgraded-соединения, а у мессенджера они есть всегда.
      closeAllWebSocketConnections();
      await closeRedis();
      // Жёсткая граница: что бы ни ждал close() — выходим не позже 3с.
      await Promise.race([
        server.close(),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      process.exit(0);
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

    // Catch uncaught errors — these were silently killing the process
    // in sandboxed dev runs (signal-wasm / argon2 native module crashes).
    // Log them so we can diagnose, but keep the server alive.
    process.on('uncaughtException', (err) => {
      console.error('[FATAL] uncaughtException:', err.message);
      console.error(err.stack);
    });
    process.on('unhandledRejection', (reason) => {
      console.error('[FATAL] unhandledRejection:', reason instanceof Error ? reason.message : reason);
      if (reason instanceof Error) console.error(reason.stack);
    });
    
  } catch (err) {
    console.error('Error starting server:', err);
    process.exit(1);
  }
}

// Only auto-start when executed directly (not imported by Vitest or other
// modules — `VITEST` is injected by the test runner).
const isTestRun = !!process.env['VITEST'];
if (!isTestRun) {
  start();
}
import { FastifyInstance } from 'fastify';
import packageJson from '../../package.json' with { type: 'json' };
import { createHash, timingSafeEqual } from 'node:crypto';
import { checkRedisHealth } from '../redis/client.js';
import { prisma } from '../prisma/client.js';
import { resolveAllowedOrigins } from '../utils/origins.js';

/**
 * Redis is an OPTIONAL dependency. When `REDIS_URL` is not set we
 * treat Redis as "not_configured" and do NOT degrade the overall
 * health status — the API can still serve requests using in-process
 * state. Only when Redis is explicitly configured AND unreachable do
 * we report a degraded status (so the load balancer can drain the
 * instance).
 */
function isRedisConfigured(): boolean {
  return !!process.env['REDIS_URL'];
}

// ---- F-6: gate for /health/detailed -------------------------------------
//
// The DETAILED health endpoint exposes operational internals (heap/CPU
// usage, DB latency, environment). It used to be reachable WITHOUT
// authentication — an information disclosure to any anonymous scanner
// (audit finding F-6, OWASP A02). It is now gated by a shared secret:
//
//   HEALTH_DETAILED_KEY unset  -> 404, the endpoint effectively does not
//                                  exist (fail-closed default)
//   HEALTH_DETAILED_KEY set    -> requires an `X-Health-Key` request
//                                  header that matches timing-safely
//                                  (sha256 digests + timingSafeEqual,
//                                  same pattern as the invite code)
//
// The env is read PER REQUEST, so rotating the key is an env update +
// container restart — no rebuild. The public `/api/health` (DB/Redis
// status, CORS origins) remains open for load balancers and deploy.sh
// polling.
function isDetailedHealthEnabled(): boolean {
  const key = process.env['HEALTH_DETAILED_KEY'];
  return typeof key === 'string' && key.length > 0;
}

function detailedHealthKeyMatches(supplied: unknown): boolean {
  const expected = process.env['HEALTH_DETAILED_KEY'];
  if (typeof expected !== 'string' || expected.length === 0) return false;
  if (typeof supplied !== 'string' || supplied.length === 0 || supplied.length > 256) {
    return false;
  }
  const a = createHash('sha256').update(supplied).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export const healthRoutes = async (fastify: FastifyInstance) => {
  // Health check endpoint
  fastify.get('/health', async (_request, reply) => {
    try {
      // Check database connection with timeout
      const dbPromise = prisma.$queryRaw`SELECT 1`;
      const timeoutPromise = new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Database connection timeout')), 5000)
      );
      
      const [dbResult, redisHealthResult] = await Promise.allSettled([
        Promise.race([dbPromise, timeoutPromise]),
        checkRedisHealth()
      ]);
      
      const dbStatus = dbResult.status === 'fulfilled' ? 'healthy' : 'unhealthy';
      const redisConfigured = isRedisConfigured();
      const redisHealth = redisHealthResult.status === 'fulfilled'
        ? redisHealthResult.value
        : { status: 'unhealthy' as const };

      // Redis only degrades health when it is CONFIGURED but UNHEALTHY.
      // If REDIS_URL is not set, Redis is treated as optional and the
      // health endpoint returns 200/ok as long as the DB is healthy.
      const redisDegraded = redisConfigured && redisHealth.status === 'unhealthy';
      const isHealthy = dbStatus === 'healthy' && !redisDegraded;
      
      if (!isHealthy) {
        reply.code(503);
      }
      
      return {
        status: isHealthy ? 'ok' : 'degraded',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        environment: process.env['NODE_ENV'] || 'development',
        version: process.env['npm_package_version'] || '1.0.0',
        // CORS/CSRF allowlist (FRONTEND_URL, comma-separated). Lets scripts
        // and operators verify the server's allowed origins without having
        // to trigger a 403 ("polling the server", see deploy.sh).
        cors: {
          origins: resolveAllowedOrigins(),
        },
        services: {
          database: dbStatus,
          redis: redisConfigured ? redisHealth : { status: 'not_configured' },
        },
      };
    } catch (error) {
      fastify.log.error({ error: 'Health check failed', details: error });
      reply.code(500).send({
        status: 'error',
        message: 'Health check failed',
      });
      return;
    }
  });

  // Detailed health check endpoint (F-6: gated, see helpers above)
  fastify.get('/health/detailed', async (request, reply) => {
    // Fail-closed: without a configured key the endpoint answers 404 —
    // anonymous scanners cannot even learn it exists.
    if (!isDetailedHealthEnabled()) {
      reply.code(404).send({ status: 'error', message: 'Not Found' });
      return;
    }

    // Headers can arrive as string[] (repeated header) — take the first.
    const suppliedHeader = request.headers['x-health-key'];
    const supplied = Array.isArray(suppliedHeader) ? suppliedHeader[0] : suppliedHeader;
    if (!detailedHealthKeyMatches(supplied)) {
      // SECURITY: never log the supplied key value — only the fact of
      // the rejected attempt (operator rotates the env value if noise
      // appears in the logs).
      request.server.log.warn(
        { event: 'health_detailed_unauthorized', ip: request.ip },
        'Detailed health check rejected: missing/invalid key',
      );
      reply.code(401).send({ status: 'error', message: 'Unauthorized' });
      return;
    }

    try {
      // Check database
      const dbStart = Date.now();
      try {
        await prisma.$queryRaw`SELECT 1`;
      } catch (dbErr) {
        // Database is down — degrade regardless of Redis state.
        const redisConfigured = isRedisConfigured();
        const redisHealth = await checkRedisHealth().catch(() => ({ status: 'unhealthy' as const }));
        reply.code(503);
        return {
          status: 'degraded',
          timestamp: new Date().toISOString(),
          uptime: process.uptime(),
          environment: process.env['NODE_ENV'] || 'development',
          version: process.env['npm_package_version'] || '1.0.0',
          services: {
            database: {
              status: 'unhealthy',
              latency: Date.now() - dbStart,
              error: dbErr instanceof Error ? dbErr.message : 'unknown',
            },
            redis: redisConfigured ? redisHealth : { status: 'not_configured' },
          },
          memory: {
            used: process.memoryUsage().heapUsed,
            total: process.memoryUsage().heapTotal,
            external: process.memoryUsage().external,
            rss: process.memoryUsage().rss,
          },
          cpu: process.cpuUsage(),
        };
      }
      const dbLatency = Date.now() - dbStart;
      
      // Check Redis
      const redisConfigured = isRedisConfigured();
      const redisHealth = await checkRedisHealth();

      // Redis is optional — only degrade when configured AND unhealthy.
      const redisDegraded = redisConfigured && redisHealth.status === 'unhealthy';
      const isHealthy = !redisDegraded;
      
      if (!isHealthy) {
        reply.code(503);
      }
      
      return {
        status: isHealthy ? 'ok' : 'degraded',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        environment: process.env['NODE_ENV'] || 'development',
        version: process.env['npm_package_version'] || '1.0.0',
        services: {
          database: {
            status: 'healthy',
            latency: dbLatency,
          },
          redis: redisConfigured ? redisHealth : { status: 'not_configured' },
        },
        memory: {
          used: process.memoryUsage().heapUsed,
          total: process.memoryUsage().heapTotal,
          external: process.memoryUsage().external,
          rss: process.memoryUsage().rss,
        },
        cpu: process.cpuUsage(),
      };
    } catch (error) {
      fastify.log.error({ error: 'Detailed health check failed', details: error });
      reply.code(500).send({
        status: 'error',
        message: 'Health check failed',
        services: {
          database: 'unhealthy',
          redis: 'unknown',
        },
      });
      return;
    }
  });

  // Version endpoint - информация о версии приложения
  fastify.get('/version', async (_request, reply) => {
    try {
      return {
        version: packageJson.version,
        name: packageJson.name,
        environment: process.env['NODE_ENV'] || 'development',
        timestamp: new Date().toISOString(),
        dependencies: {
          fastify: packageJson.dependencies.fastify,
          '@prisma/client': packageJson.dependencies['@prisma/client']
        },
      };
    } catch (error) {
      fastify.log.error({ error: 'Version endpoint failed', details: error });
      reply.code(500).send({
        error: 'Failed to get version info',
      });
      return;
    }
  });
};

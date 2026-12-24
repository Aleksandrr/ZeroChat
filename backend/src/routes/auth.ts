import { FastifyInstance, FastifyRequest } from 'fastify';
import {
  registerUser,
  loginUser,
  logoutUser,
  refreshTokens,
} from '../services/auth.js';
import { sanitizeDisplayName } from '../utils/sanitize.js';
import { verifyAccessToken } from '../utils/jwt.js';
import { checkLock, recordFailure, recordSuccess, sleep } from '../utils/login-guard.js';
import { inviteGateHandler, registerValidationHandler, loginValidationHandler, registrationMode } from './auth-invite.js';
import { authSessionsRoutes } from './auth-sessions.js';

export const authRoutes = async (fastify: FastifyInstance) => {
  // ==================== REGISTRATION STATUS ====================
  // Public (no auth): lets the client render the invite-code field only
  // when the server actually requires it — before the user fills the form.
  fastify.get('/registration-status', async () => {
    return {
      success: true,
      mode: registrationMode(),
    };
  });

  // Rate limit configuration for auth endpoints.
  // AUTH_RATE_LIMIT_MAX / LOGIN_RATE_LIMIT_MAX / AUTH_RATE_LIMIT_WINDOW_MS
  // let integration/system tests raise the limits — every request there
  // comes from 127.0.0.1 and shares a single per-(ip,url) bucket.
  const authWindowMs = parseInt(process.env['AUTH_RATE_LIMIT_WINDOW_MS'] || '3600000', 10);
  const authRateLimitOptions = {
    timeWindow: authWindowMs,
    max: parseInt(process.env['AUTH_RATE_LIMIT_MAX'] || '5', 10),
    keyGenerator: (request: FastifyRequest) => `${request.ip}:${request.url}`,
  };

  const loginRateLimitOptions = {
    timeWindow: authWindowMs,
    max: parseInt(process.env['LOGIN_RATE_LIMIT_MAX'] || '10', 10),
    keyGenerator: (request: FastifyRequest) => `${request.ip}:${request.url}`,
  };

  // ==================== REGISTER ====================
  fastify.post('/register', {
    preHandler: [inviteGateHandler, registerValidationHandler],
    config: {
      rateLimit: authRateLimitOptions,
    },
    handler: async (request, reply) => {
      try {
        const { username, password, displayName } = request.body as {
          username: string;
          password: string;
          displayName?: string;
        };

        // Input normalization (audit rec. P1-1): display names are free
        // text. NFKC + stripping of control/zero-width/bidi characters and
        // angle brackets happens BEFORE storing, so a stored payload loses
        // its "stored XSS" character regardless of which renderer (current
        // or future) touches it. Input that sanitizes to empty falls back to
        // the username inside registerUser.
        const cleanDisplayName = sanitizeDisplayName(displayName) || undefined;

        const result = await registerUser(username, password, cleanDisplayName);
        
        // Устанавливаем refresh token в HTTP-only cookie.
        // iter66/ZAP: SameSite=Lax ВСЕГДА (в т.ч. production). Деплой
        // same-origin (nginx проксирует /api и /ws под тем же доменом),
        // кросс-сайтовой отправки refresh-cookie не существует — а Lax
        // дополнительно режет CSRF-поверхность. SameSite=None был
        // ослаблением без сценария использования (закрыто по триажу).
        // Secure=true только в production (HTTPS).
        const isProduction = process.env['NODE_ENV'] === 'production';
        reply.setCookie('refreshToken', result.tokens.refreshToken, {
          httpOnly: true,
          secure: isProduction,
          sameSite: 'lax',
          maxAge: 7 * 24 * 60 * 60, // 7 дней
          path: '/',
        });

        return {
          success: true,
          message: 'User registered successfully',
          user: result.user,
          data: {
            accessToken: result.tokens.accessToken,
            expiresIn: result.tokens.expiresIn,
            deviceId: result.deviceId,
          },
        };
      } catch (error) {
        // Differentiate "username already exists" (an expected user-facing
        // condition, not a server fault) from genuine registration failures.
        // Logging it at ERROR level with a stack trace polluted production
        // logs and triggered false-positive alerts. Demote to WARN.
        const errMsg = error instanceof Error ? error.message : String(error);
        const requestedUsername = (request.body as { username?: string } | undefined)?.username;
        const isExistingUser =
          errMsg.toLowerCase().includes('username already exists') ||
          errMsg.toLowerCase().includes('user already exists');

        if (isExistingUser) {
          fastify.log.warn(
            { username: requestedUsername, event: 'registration_duplicate_username' },
            'Registration attempt with existing username',
          );
        } else {
          fastify.log.error(
            { error: errMsg, event: 'registration_failed' },
            'Registration failed',
          );
        }

        return reply.code(400).send({
          success: false,
          message: isExistingUser ? 'Username already exists' : 'Registration failed',
          error: errMsg,
        });
      }
    },
  });

  // ==================== LOGIN ====================
  fastify.post('/login', {
    preHandler: loginValidationHandler,
    config: {
      rateLimit: loginRateLimitOptions,
    },
    handler: async (request, reply) => {
      // Hoisted out of `try` so the catch path can feed the login-guard
      // (recordFailure) with the attempted username.
      const { username, password, deviceId } = request.body as {
        username: string;
        password: string;
        deviceId?: string;
      };

      try {
        // Per-account login throttling, layer 1 (audit rec. P2): IP-only
        // rate limits punish honest shared-NAT users while a distributed
        // attacker rotating IPs gets a free run at a single account. After
        // maxLoginAttempts (5) consecutive failures the account is locked
        // for lockoutDuration (15 min) with 429, regardless of source IP.
        // Applied to the username, uniformly for existing and non-existing
        // accounts — no enumeration oracle.
        const lock = checkLock(username);
        if (lock.locked) {
          reply.header('Retry-After', Math.ceil(lock.retryAfterMs / 1000));
          return reply.code(429).send({
            success: false,
            message: 'Too many failed login attempts. Try again later.',
            error: 'Account temporarily locked',
          });
        }

        const ip = request.ip;
        const result = await loginUser(username, password, deviceId, ip);
        recordSuccess(username);

        // Устанавливаем refresh token в HTTP-only cookie (SameSite=Lax всегда — см. регистрацию)
        const isProduction = process.env['NODE_ENV'] === 'production';
        reply.setCookie('refreshToken', result.tokens.refreshToken, {
          httpOnly: true,
          secure: isProduction,
          sameSite: 'lax',
          maxAge: 7 * 24 * 60 * 60,
          path: '/',
        });

        // API consistency: lift `deviceNeedsVerification` (and the
        // other top-level fields clients actually read) out of `data`.
        // The nested `data` block is preserved for backward compat
        // with clients that still read `response.data.deviceNeedsVerification`.
        // SECURITY (original review finding #9, closed by the e2e media
        // smoke): refreshToken travels ONLY in the httpOnly cookie —
        // never in the body, where XSS could read it. The frontend
        // refresh flow uses the cookie (services/auth/types.ts).
        return {
          success: true,
          message: 'Login successful',
          user: result.user,
          accessToken: result.tokens.accessToken,
          expiresIn: result.tokens.expiresIn,
          deviceId: result.deviceId,
          deviceNeedsVerification: result.deviceNeedsVerification, // top-level for client convenience
          data: {
            user: result.user,
            accessToken: result.tokens.accessToken,
            expiresIn: result.tokens.expiresIn,
            deviceId: result.deviceId,
            deviceNeedsVerification: result.deviceNeedsVerification,
          },
        };
      } catch (error) {
        fastify.log.error({ error: 'Login failed', details: error });

        // Per-account throttling, layer 2 (audit rec. P2): progressive
        // delay — every consecutive failure adds a quadratic async sleep
        // (250ms, 1s, 2.25s … capped at 5s) before the response, so
        // credential stuffing gets progressively more expensive. The sleep
        // is await-based and never blocks the event loop.
        const delayMs = recordFailure(username);
        if (delayMs > 0) {
          await sleep(delayMs);
        }

        // SECURITY (DAST finding): never echo raw `error.message` to the
        // client — unexpected internal errors (Prisma, argon2, etc.) can
        // leak implementation details. Allowlist the known client-facing
        // auth error messages; everything else gets a generic one.
        const raw = error instanceof Error ? error.message : '';
        // Only the exact messages loginUser's auth path emits are safe to
        // echo; anything else (Prisma/argon2/internal) gets the generic.
        const KNOWN_AUTH_ERRORS = ['Invalid credentials'];
        const clientError = KNOWN_AUTH_ERRORS.includes(raw)
          ? raw
          : 'Invalid credentials';
        return reply.code(401).send({
          success: false,
          message: 'Login failed',
          error: clientError,
        });
      }
    },
  });

  // ==================== LOGOUT ====================
  fastify.post('/logout', {
    preHandler: async (request, reply) => {
      try {
        const refreshTokenCookie = request.cookies['refreshToken'];
        
        if (refreshTokenCookie) {
          // Получаем tokenId из refresh token
          const { verifyRefreshToken } = await import('../utils/jwt.js');
          const decoded = await verifyRefreshToken(refreshTokenCookie);
          
          // Отзываем токен
          await logoutUser(decoded.tokenId);
        }

        // Очищаем cookie
        reply.clearCookie('refreshToken', { path: '/' });

        return { success: true, message: 'Logout successful' };
      } catch {
        // Даже при ошибке очищаем cookie
        reply.clearCookie('refreshToken', { path: '/' });
        return { success: true, message: 'Logout successful' };
      }
    },
    handler: async () => {
      return { success: true, message: 'Logout successful' };
    },
  });

  // ==================== REFRESH TOKEN ====================
  fastify.post('/refresh', {
    handler: async (request, reply) => {
      try {
        // Try to get refresh token from cookie first, then from Authorization header
        let refreshToken = request.cookies['refreshToken'];
        
        if (!refreshToken) {
          // Also try Authorization header (Bearer token)
          const authHeader = request.headers.authorization;
          if (authHeader && authHeader.startsWith('Bearer ')) {
            refreshToken = authHeader.substring(7);
          }
        }
        
        if (!refreshToken) {
          fastify.log.warn('No refresh token provided in cookie or header');
          return reply.code(401).send({
            success: false,
            message: 'No refresh token provided',
          });
        }

        // Выполняем ротацию токенов
        const newTokens = await refreshTokens(refreshToken);

        // Устанавливаем новый refresh token в cookie (SameSite=Lax всегда — см. регистрацию)
        const isProduction = process.env['NODE_ENV'] === 'production';
        reply.setCookie('refreshToken', newTokens.refreshToken, {
          httpOnly: true,
          secure: isProduction,
          sameSite: 'lax',
          maxAge: 7 * 24 * 60 * 60,
          path: '/',
        });

        // Возвращаем новый access token (refresh token уже в httpOnly cookie)
        return {
          success: true,
          data: {
            accessToken: newTokens.accessToken,
            expiresIn: newTokens.expiresIn,
            tokenId: newTokens.tokenId,
          },
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Invalid refresh token';
        fastify.log.error({
          event: 'token_refresh_failed',
          error: errorMessage,
          details: error,
          // Avoid logging the token itself for security
          tokenId: (error as { tokenId?: string }).tokenId,
        });
        
        // Проверяем, является ли это security alert (token leak detected)
        const isSecurityAlert = error instanceof Error && error.message.includes('SECURITY_ALERT');
        
        if (isSecurityAlert) {
          // Очищаем cookie при security alert
          reply.clearCookie('refreshToken', { path: '/' });
          
          return reply.code(401).send({
            success: false,
            message: 'Security alert: Token leak detected. All sessions revoked.',
            error: 'SECURITY_ALERT',
            securityAlert: true,
          });
        }
        
        // Return specific error messages for better client handling
        let clientMessage = 'Token refresh failed';
        if (errorMessage.includes('not found')) {
          clientMessage = 'Refresh token not found';
        } else if (errorMessage.includes('expired')) {
          clientMessage = 'Refresh token has expired';
        } else if (errorMessage.includes('revoked')) {
          clientMessage = 'Refresh token has been revoked';
        } else if (errorMessage.includes('Invalid')) {
          clientMessage = 'Invalid refresh token';
        }
        
        return reply.code(401).send({
          success: false,
          message: clientMessage,
          error: errorMessage,
        });
      }
    },
  });

  // ==================== GET CURRENT USER ====================;

  // Get a new JWT with a different deviceId (multi-device scenario)
  fastify.post('/refresh-device', {
    preHandler: async (request, reply) => {
      try {
        const authHeader = request.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return reply.code(401).send({ success: false, message: 'No token provided' });
        }
        const token = authHeader.substring(7);
        const decoded = verifyAccessToken(token);
        request.user = decoded;
      } catch {
        return reply.code(401).send({ success: false, message: 'Invalid token' });
      }
    },
    handler: async (request, reply) => {
      try {
        const userId = request.user!.userId;
        const userUsername = request.user!.username || '';
        const { newDeviceId } = request.body as { newDeviceId: string };
        
        if (!newDeviceId) {
          return reply.code(400).send({
            success: false,
            message: 'newDeviceId is required',
          });
        }
        
        // Import prisma and JWT utilities
        const { prisma } = await import('../prisma/client.js');
        const { generateAccessToken, generateRefreshToken } = await import('../utils/jwt.js');
        
        // Verify the device belongs to this user
        const device = await prisma.device.findFirst({
          where: { userId, deviceId: newDeviceId, isActive: true },
        });
        
        if (!device) {
          return reply.code(403).send({
            success: false,
            message: 'Device not found or not authorized',
          });
        }
        
        // Check if device needs verification
        const needsVerification = device.verifiedAt === null;
        
        // Generate new tokens with the new deviceId
        const accessToken = generateAccessToken({ userId, username: userUsername, deviceId: newDeviceId });
        const refreshToken = await generateRefreshToken(userId, newDeviceId);
        
        fastify.log.info({ userId, newDeviceId }, '[Auth] Device token refreshed');
        
        return {
          success: true,
          accessToken,
          refreshToken: refreshToken.token,
          deviceId: newDeviceId,
          deviceNeedsVerification: needsVerification,
        };
      } catch (error) {
        fastify.log.error({ error: 'Failed to refresh device token', details: error });
        return reply.code(500).send({
          success: false,
          message: 'Failed to refresh device token',
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    },
  });

  // Session management routes (me/sessions/unregister) live in auth-sessions.ts
  await fastify.register(authSessionsRoutes);
};

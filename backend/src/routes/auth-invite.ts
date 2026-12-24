/**
 * Registration/login prehandlers: invite gate, input validation.
 * Extracted from routes/auth.ts (RULES.md §1.11).
 */
import { FastifyRequest, FastifyReply } from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { validateRegisterInput, validateLoginInput } from '../middleware/validation.js';

//
// REGISTRATION_MODE:
//   'invite' (DEFAULT) — registration requires a valid invite code
//   'open'              — anyone can register
//
// The current invite code lives in REGISTRATION_INVITE_CODE. It is read
// PER REQUEST (not at boot) so rotating it only needs an env update +
// container restart — no code change. deploy.sh generates the code on
// first run, prints it after every deploy and can rotate it
// (--rotate-invite).
//
// Comparison is timing-safe (sha256 digests + timingSafeEqual) so the
// response time does not leak how many characters of the code matched.
// Fail-closed: invite mode with no configured code rejects everyone.

export function registrationMode(): 'invite' | 'open' {
  return process.env['REGISTRATION_MODE'] === 'open' ? 'open' : 'invite';
}

function inviteCodeMatches(supplied: unknown): boolean {
  const expected = process.env['REGISTRATION_INVITE_CODE'];
  if (typeof expected !== 'string' || expected.length === 0) return false;
  if (typeof supplied !== 'string' || supplied.length === 0 || supplied.length > 128) {
    return false;
  }
  const a = createHash('sha256').update(supplied).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

// Invite gate as a preHandler: runs BEFORE input validation so probing
// registrations cannot even learn username validity without a valid code.
export const inviteGateHandler = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  if (registrationMode() !== 'invite') return;
  const { inviteCode } = (request.body ?? {}) as { inviteCode?: unknown };
  if (!inviteCodeMatches(inviteCode)) {
    request.server.log.warn(
      { event: 'registration_invite_rejected', username: (request.body as { username?: string } | undefined)?.username },
      'Registration rejected: invite required/invalid',
    );
    reply.code(403).send({
      success: false,
      message: 'Registration is invite-only: a valid invite code is required',
      code: 'INVITE_REQUIRED',
    });
  }
};

// Pre-handler wrappers for validation
export const registerValidationHandler = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  const result = validateRegisterInput(request as FastifyRequest<{ Body: { username: string; password: string; displayName?: string } }>);
  if (!result.valid) {
    // SECURITY: never log the password (or any field that might
    // contain one). We strip `password` from the body before
    // logging the validation failure — logs are often shipped to
    // long-term storage with broader read access than the API.
    const { password: _pw, ...safeBody } = (request.body as { password?: string } | undefined) ?? {};
    request.server.log.warn({
      event: 'validation_failed',
      endpoint: '/api/auth/register',
      errors: result.errors,
      body: safeBody,
    }, 'Registration validation failed');
    reply.code(400).send({
      success: false,
      message: 'Validation failed',
      errors: result.errors,
    });
  }
};

export const loginValidationHandler = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  const result = validateLoginInput(request as FastifyRequest<{ Body: { username: string; password: string } }>);
  if (!result.valid) {
    // SECURITY: same as above — never log the password.
    const { password: _pw, ...safeBody } = (request.body as { password?: string } | undefined) ?? {};
    request.server.log.warn({
      event: 'validation_failed',
      endpoint: '/api/auth/login',
      errors: result.errors,
      body: safeBody,
    }, 'Login validation failed');
    reply.code(400).send({
      success: false,
      message: 'Validation failed',
      errors: result.errors,
    });
  }
};

/**
 * JWT ALGORITHM PINNING (F-5) — unit tests.
 *
 * `utils/jwt.ts` pins `algorithms: ['HS256']` on every verify and
 * `algorithm: 'HS256'` on every sign call. These tests prove the verify
 * side actually enforces the pin: tokens signed with the SAME secret but a
 * DIFFERENT algorithm (the "algorithm confusion" attack), unsigned
 * `alg: none` tokens and wrong-secret tokens must all be rejected.
 *
 * The module resolves JWT_SECRET at import time, so the env is pinned at
 * the top and the module is imported DYNAMICALLY in beforeAll (ESM static
 * imports are hoisted above the assignments — see csrf-origin.test.ts for
 * the established pattern). No database is touched: verifyAccessToken is
 * pure crypto.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Pin a known secret so tests can craft tokens with the SAME secret but a
// different algorithm — exactly what an attacker sends.
process.env['JWT_SECRET'] = 'test-jwt-secret-for-algorithm-pinning-0123456789';
process.env['NODE_ENV'] = 'test';

import jwt from 'jsonwebtoken';

const SECRET = process.env['JWT_SECRET'] as string;

let jwtUtils: typeof import('../jwt.js');

beforeAll(async () => {
  jwtUtils = await import('../jwt.js');
});

afterAll(() => {
  // nothing to clean up — pure functions, no handles
});

// Hand-crafted `alg: none` token: base64url(header).base64url(payload)
// with an EMPTY signature part — what an attacker sends hoping the
// verifier accepts unsigned tokens.
function craftNoneToken(payload: object): string {
  const enc = (obj: object) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(payload)}.`;
}

describe('JWT algorithm pinning (F-5)', () => {
  const payload = { userId: 'u1', username: 'alice', deviceId: 'dev_1' };

  describe('verifyAccessToken', () => {
    it('accepts a server-signed HS256 token (roundtrip)', () => {
      const token = jwtUtils.generateAccessToken(payload);
      const decoded = jwtUtils.verifyAccessToken(token);
      expect(decoded.userId).toBe('u1');
      expect(decoded.username).toBe('alice');
      expect(decoded.deviceId).toBe('dev_1');
    });

    it('rejects an `alg: none` token (unsigned)', () => {
      const token = craftNoneToken({ ...payload, exp: Date.now() / 1000 + 600 });
      expect(() => jwtUtils.verifyAccessToken(token)).toThrow('Invalid access token');
    });

    it('rejects an HS512 token signed with the SAME secret', () => {
      const token = jwt.sign(payload, SECRET, { algorithm: 'HS512', expiresIn: '10m' });
      expect(() => jwtUtils.verifyAccessToken(token)).toThrow('Invalid access token');
    });

    it('rejects an HS384 token signed with the SAME secret', () => {
      const token = jwt.sign(payload, SECRET, { algorithm: 'HS384', expiresIn: '10m' });
      expect(() => jwtUtils.verifyAccessToken(token)).toThrow('Invalid access token');
    });

    it('rejects an HS256 token signed with a DIFFERENT secret', () => {
      const token = jwt.sign(payload, 'attacker-controlled-secret', {
        algorithm: 'HS256',
        expiresIn: '10m',
      });
      expect(() => jwtUtils.verifyAccessToken(token)).toThrow('Invalid access token');
    });

    it('rejects garbage input', () => {
      expect(() => jwtUtils.verifyAccessToken('not-a-jwt')).toThrow('Invalid access token');
      expect(() => jwtUtils.verifyAccessToken('')).toThrow('Invalid access token');
      expect(() => jwtUtils.verifyAccessToken('a.b.c.d')).toThrow('Invalid access token');
    });
  });

  describe('isTokenExpired (decode-only helper)', () => {
    it('reports a future-dated token as not expired', () => {
      const token = jwtUtils.generateAccessToken(payload);
      expect(jwtUtils.isTokenExpired(token)).toBe(false);
    });

    it('reports an expired token as expired', () => {
      const token = jwt.sign(payload, SECRET, { algorithm: 'HS256', expiresIn: -10 });
      expect(jwtUtils.isTokenExpired(token)).toBe(true);
    });

    it('reports garbage as expired (fail-safe)', () => {
      expect(jwtUtils.isTokenExpired('garbage')).toBe(true);
    });

    it('reports a token WITHOUT an exp claim as expired (fail-safe)', () => {
      // No expiresIn → no exp claim: decode succeeds but there is nothing
      // to compare against, so the helper must fail closed.
      const token = jwt.sign(payload, SECRET, { algorithm: 'HS256' });
      expect(jwtUtils.isTokenExpired(token)).toBe(true);
    });
  });
});

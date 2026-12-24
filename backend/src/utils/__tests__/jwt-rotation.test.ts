/**
 * Unit — utils/jwt.ts: refresh-token rotation + leak detection.
 *
 * Gap closed by mutation iteration #67 (plan 007 «mutator»): the rotation
 * choreography — including the SECURITY_ALERT path that revokes ALL user
 * tokens on family reuse — was previously exercised only by the slow
 * real-DB integration suite, so its mutants were invisible to a fast
 * mutation run. Prisma and the argon2 helpers are mocked: the unit under
 * test is the token logic itself (sign/verify/branching), not the KDF.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';

const prismaMock = vi.hoisted(() => ({
  refreshToken: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
  },
  user: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));

vi.mock('../../prisma/client', () => ({ prisma: prismaMock }));

vi.mock('../../utils/password', () => ({
  hashSecret: vi.fn(async (s: string) => `hashed(${s.slice(0, 8)}…)`),
  verifySecret: vi.fn(async () => true),
  // utils/jwt.ts only imports hashSecret/verifySecret; the rest keeps the
  // module shape intact for other importers in the same graph.
  hashPassword: vi.fn(async () => 'hash'),
  verifyPassword: vi.fn(async () => true),
}));

import {
  generateAccessToken,
  generateRefreshToken,
  generateRefreshTokenInTx,
  verifyAccessToken,
  refreshTokenRotation,
} from '../jwt.js';

// The module resolves the secret at import time: env var if set, dev
// fallback otherwise (vitest runs with NODE_ENV=test). Mirror that here so
// the fixture tokens verify regardless of ambient env.
const SECRET = process.env['JWT_SECRET'] || 'dev-jwt-secret-do-not-use-in-production';
const ALG = { algorithm: 'HS256' as const };

const makeStoredToken = (over: Record<string, unknown> = {}) => ({
  id: 'tok-1',
  tokenHash: 'hashed(eyJhbGci…)',
  userId: 'user-1',
  deviceId: 'dev-1',
  familyId: 'fam-1',
  revokedAt: null,
  expiresAt: new Date(Date.now() + 86_400_000),
  ...over,
});

const makeOldToken = () =>
  jwt.sign({ userId: 'user-1', deviceId: 'dev-1', tokenId: 'tok-1', familyId: 'fam-1' }, SECRET, ALG);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('refreshTokenRotation', () => {
  it('rotates to a NEW token pair, revoking the old one in the same family', async () => {
    const oldToken = makeOldToken();
    const tx = {
      refreshToken: { ...prismaMock.refreshToken },
      user: { ...prismaMock.user },
    };
    prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
    prismaMock.refreshToken.findUnique.mockResolvedValue(makeStoredToken());
    prismaMock.user.findUnique.mockResolvedValue({ username: 'alice' });

    const before = Date.now();
    const result = await refreshTokenRotation(oldToken);

    // Old token revoked, new one created inside the transaction
    expect(prismaMock.refreshToken.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'tok-1' }, data: { revokedAt: expect.any(Date) } }),
    );
    // Exact lookup shapes inside the transaction
    expect(prismaMock.refreshToken.findUnique).toHaveBeenCalledWith({ where: { id: 'tok-1' } });
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { username: true },
    });
    expect(prismaMock.refreshToken.create).toHaveBeenCalledTimes(1);
    const createArg = prismaMock.refreshToken.create.mock.calls[0]![0] as {
      data: {
        id: string;
        tokenHash: string;
        userId: string;
        deviceId: string | null;
        familyId: string;
        expiresAt: Date;
      };
    };
    // Exact persistence shape: same family, bound device, hashed token,
    // fresh id, 7-day expiry (±1 min tolerance for test runtime).
    expect(createArg.data.userId).toBe('user-1');
    expect(createArg.data.deviceId).toBe('dev-1');
    expect(createArg.data.familyId).toBe('fam-1');
    expect(createArg.data.tokenHash).toMatch(/^hashed\(/);
    expect(createArg.data.id).not.toBe('tok-1');
    expect(createArg.data.id).toMatch(/^[0-9a-f-]{36}$/);
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    expect(createArg.data.expiresAt.getTime() - before).toBeGreaterThan(sevenDaysMs - 60_000);
    expect(createArg.data.expiresAt.getTime() - before).toBeLessThan(sevenDaysMs + 60_000);
    // The returned pair is real and verifiable
    expect(result.refreshToken).not.toBe(oldToken);
    expect(verifyAccessToken(result.accessToken).userId).toBe('user-1');
    expect(verifyAccessToken(result.accessToken).username).toBe('alice');
    expect(result.expiresIn).toBe(15 * 60);
  });

  it('SECURITY_ALERT: reuse of a revoked token with an active sibling revokes ALL user tokens', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const oldToken = makeOldToken();
      const tx = {
        refreshToken: { ...prismaMock.refreshToken },
        user: { ...prismaMock.user },
      };
      prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
      // Stored token is revoked AND a sibling in the family is still active
      prismaMock.refreshToken.findUnique.mockResolvedValue(
        makeStoredToken({ revokedAt: new Date(Date.now() - 1000) }),
      );
      prismaMock.refreshToken.findFirst.mockResolvedValue({ id: 'tok-2' });

      await expect(refreshTokenRotation(oldToken)).rejects.toThrow('SECURITY_ALERT');

      // The leak probe looked for an active sibling in the SAME family,
      // excluding the presented token itself
      expect(prismaMock.refreshToken.findFirst).toHaveBeenCalledWith({
        where: { familyId: 'fam-1', revokedAt: null, id: { not: 'tok-1' } },
      });

      // The security event is logged for audit trails
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Token leak detected'));
      // The nuclear option: every non-revoked token of the user gets revoked
      expect(prismaMock.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'user-1', revokedAt: null },
          data: { revokedAt: expect.any(Date) },
        }),
      );
      // And no new token was issued
      expect(prismaMock.refreshToken.create).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('reuse of a revoked token WITHOUT an active sibling is just an expired session', async () => {
    const tx = {
      refreshToken: { ...prismaMock.refreshToken },
      user: { ...prismaMock.user },
    };
    prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
    prismaMock.refreshToken.findUnique.mockResolvedValue(
      makeStoredToken({ revokedAt: new Date(Date.now() - 1000) }),
    );
    prismaMock.refreshToken.findFirst.mockResolvedValue(null);

    await expect(refreshTokenRotation(makeOldToken())).rejects.toThrow('has been revoked');
    expect(prismaMock.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('rejects an expired stored token before issuing anything', async () => {
    const tx = {
      refreshToken: { ...prismaMock.refreshToken },
      user: { ...prismaMock.user },
    };
    prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
    prismaMock.refreshToken.findUnique.mockResolvedValue(
      makeStoredToken({ expiresAt: new Date(Date.now() - 1000) }),
    );

    await expect(refreshTokenRotation(makeOldToken())).rejects.toThrow('has expired');
    expect(prismaMock.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects a token whose hash does not match (stolen-then-changed scenario)', async () => {
    const { verifySecret } = await import('../../utils/password.js');
    vi.mocked(verifySecret).mockResolvedValueOnce(false);
    const tx = {
      refreshToken: { ...prismaMock.refreshToken },
      user: { ...prismaMock.user },
    };
    prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
    prismaMock.refreshToken.findUnique.mockResolvedValue(makeStoredToken());

    await expect(refreshTokenRotation(makeOldToken())).rejects.toThrow('Invalid refresh token');
  });

  it('FAIL-CLOSED: a legacy stored token without a hash cannot rotate (mutation iter #67)', async () => {
    const tx = {
      refreshToken: { ...prismaMock.refreshToken },
      user: { ...prismaMock.user },
    };
    prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
    prismaMock.refreshToken.findUnique.mockResolvedValue(makeStoredToken({ tokenHash: null }));

    await expect(refreshTokenRotation(makeOldToken())).rejects.toThrow('Invalid refresh token');
    expect(prismaMock.refreshToken.create).not.toHaveBeenCalled();
  });

  it('survives a missing user row: access token carries an empty username', async () => {
    const tx = {
      refreshToken: { ...prismaMock.refreshToken },
      user: { ...prismaMock.user },
    };
    prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
    prismaMock.refreshToken.findUnique.mockResolvedValue(makeStoredToken());
    prismaMock.user.findUnique.mockResolvedValue(null);

    const result = await refreshTokenRotation(makeOldToken());
    expect(verifyAccessToken(result.accessToken).username).toBe('');
  });

  it('rejects a foreign-signed JWT without touching the database', async () => {
    const foreign = jwt.sign(
      { userId: 'user-1', deviceId: 'dev-1', tokenId: 'tok-1', familyId: 'fam-1' },
      'a-completely-different-secret-32-chars-min',
      ALG,
    );
    await expect(refreshTokenRotation(foreign)).rejects.toThrow('Invalid refresh token');
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a token id that is unknown to the database', async () => {
    const tx = {
      refreshToken: { ...prismaMock.refreshToken },
      user: { ...prismaMock.user },
    };
    prismaMock.$transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx));
    prismaMock.refreshToken.findUnique.mockResolvedValue(null);

    await expect(refreshTokenRotation(makeOldToken())).rejects.toThrow('not found');
  });

  it('generateAccessToken always pins HS256 and rounds the payload', () => {
    const token = generateAccessToken({ userId: 'u', username: 'n', deviceId: 'd' });
    const header = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64').toString('utf8'));
    expect(header.alg).toBe('HS256');
    const payload = verifyAccessToken(token);
    expect(payload.tokenId).toBe(''); // access token is not bound to a refresh token
  });
});

describe('generateRefreshToken / generateRefreshTokenInTx', () => {
  it('persists an exact row shape with a 7-day expiry and verifiable token', async () => {
    const before = Date.now();
    const result = await generateRefreshToken('user-9', 'dev-9', 'fam-9');

    expect(prismaMock.refreshToken.create).toHaveBeenCalledTimes(1);
    const arg = prismaMock.refreshToken.create.mock.calls[0]![0] as {
      data: {
        id: string;
        tokenHash: string;
        userId: string;
        deviceId: string | null;
        familyId: string;
        expiresAt: Date;
      };
    };
    expect(arg.data.id).toBe(result.tokenId);
    expect(arg.data.userId).toBe('user-9');
    expect(arg.data.deviceId).toBe('dev-9');
    // familyId argument wins over the auto-generated one
    expect(arg.data.familyId).toBe('fam-9');
    expect(result.familyId).toBe('fam-9');
    expect(arg.data.tokenHash).toMatch(/^hashed\(/);
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    expect(arg.data.expiresAt.getTime() - before).toBeGreaterThan(sevenDaysMs - 60_000);
    expect(arg.data.expiresAt.getTime() - before).toBeLessThan(sevenDaysMs + 60_000);
    expect(result.expiresAt.getTime()).toBe(arg.data.expiresAt.getTime());
    // The token itself is a valid HS256 JWT bound to the same ids
    const decoded = verifyAccessToken(result.token) as unknown as Record<string, string>;
    expect(decoded['userId']).toBe('user-9');
    expect(decoded['deviceId']).toBe('dev-9');
    expect(decoded['tokenId']).toBe(result.tokenId);
    expect(decoded['familyId']).toBe('fam-9');
  });

  it('auto-generates a familyId when none is provided', async () => {
    const result = await generateRefreshToken('user-9');
    expect(result.familyId).toMatch(/^[0-9a-f-]{36}$/);
    // No device → stored as null (unbound session)
    const arg = prismaMock.refreshToken.create.mock.calls[0]![0] as { data: { deviceId: string | null } };
    expect(arg.data.deviceId).toBeNull();
  });

  it('generateRefreshTokenInTx writes through the given transaction client', async () => {
    const tx = {
      refreshToken: { create: vi.fn().mockResolvedValue({}) },
    };
    const before = Date.now();
    const result = await generateRefreshTokenInTx(tx as never, 'user-tx', 'dev-tx', 'fam-tx');

    // Wrote via the TRANSACTION client, not the global prisma mock
    expect(tx.refreshToken.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.refreshToken.create).not.toHaveBeenCalled();
    const arg = tx.refreshToken.create.mock.calls[0]![0] as { data: { userId: string; deviceId: string; familyId: string; expiresAt: Date } };
    expect(arg.data.userId).toBe('user-tx');
    expect(arg.data.deviceId).toBe('dev-tx');
    expect(arg.data.familyId).toBe('fam-tx');
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    expect(arg.data.expiresAt.getTime() - before).toBeGreaterThan(sevenDaysMs - 60_000);
    expect(arg.data.expiresAt.getTime() - before).toBeLessThan(sevenDaysMs + 60_000);
    // And the returned token is bound to the same ids
    const decoded = verifyAccessToken(result.token) as unknown as Record<string, string>;
    expect(decoded['userId']).toBe('user-tx');
    expect(decoded['familyId']).toBe('fam-tx');
  });
});

describe('JWT_SECRET env resolution (fail-safe default)', () => {
  it('signs with the env secret, not the dev fallback (external oracle)', async () => {
    vi.stubEnv('JWT_SECRET', 'env-driven-test-secret-32-chars!!');
    try {
      vi.resetModules();
      const fresh = await import('../jwt.js');
      const token = fresh.generateAccessToken({ userId: 'env-u', username: 'env-n', deviceId: 'env-d' });
      // Verify with an independent jsonwebtoken call using the env secret
      const payload = jwt.verify(token, 'env-driven-test-secret-32-chars!!', {
        algorithms: ['HS256'],
      }) as Record<string, string>;
      expect(payload['userId']).toBe('env-u');
      // ...and NOT with the dev fallback
      expect(() =>
        jwt.verify(token, 'dev-jwt-secret-do-not-use-in-production', { algorithms: ['HS256'] }),
      ).toThrow();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

/**
 * Unit contract for the production fail-fast secrets check.
 *
 * Regression (iter #68): `HMAC_SECRET` was removed from REQUIRED_SECRETS
 * together with the client-side HMAC request-signing flow (the master
 * secret was baked into the frontend bundle and recoverable from
 * DevTools — see routes/keys-helpers.ts). A production boot must NOT
 * demand a secret that no code consumes, while the four real secrets
 * stay fail-fast enforced.
 *
 * `checkProductionSecrets()` reads `process.env` at call time (not at
 * import time), so the module can be imported once and exercised with
 * per-test env mutations.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkProductionSecrets } from '../secrets-check.js';

/** Keys this suite is allowed to mutate — saved/restored around each test. */
const MANAGED_KEYS = [
  'NODE_ENV',
  'JWT_SECRET',
  'ENCRYPTION_KEY',
  'COOKIE_SECRET',
  'ENCRYPTION_SALT',
  'HMAC_SECRET',
] as const;

const SAVED: Record<string, string | undefined> = {};
for (const key of MANAGED_KEYS) SAVED[key] = process.env[key];

function setProductionEnv(): void {
  process.env['NODE_ENV'] = 'production';
  process.env['JWT_SECRET'] = 'a'.repeat(32);
  process.env['ENCRYPTION_KEY'] = 'b'.repeat(32);
  process.env['COOKIE_SECRET'] = 'c'.repeat(32);
  process.env['ENCRYPTION_SALT'] = '0123456789abcdef0123456789abcdef';
  delete process.env['HMAC_SECRET'];
}

describe('checkProductionSecrets (production fail-fast)', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => { throw new Error('process.exit called'); }) as never);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    setProductionEnv();
  });

  afterEach(() => {
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    for (const key of MANAGED_KEYS) {
      if (SAVED[key] === undefined) delete process.env[key];
      else process.env[key] = SAVED[key];
    }
  });

  it('REGRESSION iter #68: production boot passes WITHOUT HMAC_SECRET', () => {
    expect(() => checkProductionSecrets()).not.toThrow();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('an explicitly set HMAC_SECRET is neither required nor rejected (unused)', () => {
    process.env['HMAC_SECRET'] = 'legacy-value-operators-may-still-have';
    expect(() => checkProductionSecrets()).not.toThrow();
  });

  it('missing JWT_SECRET exits 1', () => {
    delete process.env['JWT_SECRET'];
    expect(() => checkProductionSecrets()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('JWT_SECRET'));
  });

  it('weak (short) COOKIE_SECRET exits 1', () => {
    process.env['COOKIE_SECRET'] = 'too-short';
    expect(() => checkProductionSecrets()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('at least 32 chars'),
    );
  });

  it('ENCRYPTION_SALT that is not exactly 32 hex chars exits 1', () => {
    process.env['ENCRYPTION_SALT'] = 'zz-not-hex-at-all-xxxxxxxxxxxxxxxx';
    expect(() => checkProductionSecrets()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('32 hex chars'),
    );
  });

  it('non-production environments are a no-op even with no secrets', () => {
    process.env['NODE_ENV'] = 'test';
    for (const key of MANAGED_KEYS) {
      if (key !== 'NODE_ENV') delete process.env[key];
    }
    expect(() => checkProductionSecrets()).not.toThrow();
    expect(exitSpy).not.toHaveBeenCalled();
  });
});

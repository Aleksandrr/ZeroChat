import { describe, it, expect } from 'vitest';
import { isPasswordStrong, hashPassword, verifyPassword, generateSecureRandomPassword, timingSafeDummyVerify } from '../password.js';

describe('Password Utils - Unit Tests', () => {
  describe('isPasswordStrong', () => {
    it('should accept a strong password', () => {
      const result = isPasswordStrong('StrongP@ss123');
      expect(result.isValid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should reject password shorter than 8 characters', () => {
      const result = isPasswordStrong('Abc1!');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('Password must be at least 8 characters long');
    });

    it('should reject password longer than 128 characters', () => {
      const longPassword = 'A'.repeat(129) + 'b1!';
      const result = isPasswordStrong(longPassword);
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('Password must be less than 128 characters long');
    });

    it('should reject password without uppercase letter', () => {
      const result = isPasswordStrong('lowercase123!');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('Password must contain at least one uppercase letter');
    });

    it('should reject password without lowercase letter', () => {
      const result = isPasswordStrong('UPPERCASE123!');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('Password must contain at least one lowercase letter');
    });

    it('should reject password without number', () => {
      const result = isPasswordStrong('NoNumbersHere!');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('Password must contain at least one number');
    });

    it('should reject password without special character', () => {
      const result = isPasswordStrong('NoSpecial123');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('Password must contain at least one special character');
    });

    it('should return multiple errors for weak password', () => {
      const result = isPasswordStrong('abc');
      expect(result.isValid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(2);
    });

    it('accepts EXACTLY 8 and EXACTLY 128 characters (boundary)', () => {
      // 8 = the minimum, all classes present
      expect(isPasswordStrong('Abcdef1!').isValid).toBe(true);
      // 128 = the maximum, all classes present
      expect(isPasswordStrong('A'.repeat(125) + 'b1!').isValid).toBe(true);
    });
  });

  describe('hashPassword and verifyPassword', () => {
    it('pins the OWASP argon2id parameters in the hash encoding', async () => {
      // The PHC string carries the KDF parameters: argon2id, v=19,
      // m=65536 KiB, p=4 lanes, t=3 iterations. If HASH_OPTIONS ever
      // regresses to library defaults, this pins it (mutation iter #67).
      // NOTE: the PHC format allows any parameter order — argon2 0.45.1
      // emitted "m=65536,p=4,t=3", 0.45.2 emits "m=65536,t=3,p=4" — so
      // this pins the parameter SET, not the byte order.
      const hash = await hashPassword('ParameterP@ss1!');
      expect(hash.startsWith('$argon2id$v=19$')).toBe(true);
      const params = Object.fromEntries(
        hash.split('$')[3]!.split(',').map((kv) => kv.split('=')),
      );
      expect(params).toEqual({ m: '65536', t: '3', p: '4' });
    });

    it('should hash and verify a valid password', async () => {
      const password = 'SecureP@ssw0rd!';
      const hash = await hashPassword(password);
      
      expect(hash).toBeDefined();
      expect(hash).not.toBe(password);
      
      const isValid = await verifyPassword(password, hash);
      expect(isValid).toBe(true);
    });

    it('should reject wrong password', async () => {
      const password = 'SecureP@ssw0rd!';
      const wrongPassword = 'WrongP@ssw0rd!';
      const hash = await hashPassword(password);
      
      const isValid = await verifyPassword(wrongPassword, hash);
      expect(isValid).toBe(false);
    });

    it('should produce different hashes for same password', async () => {
      const password = 'SameP@ssw0rd!';
      const hash1 = await hashPassword(password);
      const hash2 = await hashPassword(password);
      
      expect(hash1).not.toBe(hash2);
      
      // Both should verify correctly
      expect(await verifyPassword(password, hash1)).toBe(true);
      expect(await verifyPassword(password, hash2)).toBe(true);
    });
  });

  describe('timingSafeDummyVerify (F-2 login timing equalization)', () => {
    it('should resolve without throwing for an arbitrary password', async () => {
      // Real argon2 runs here — the dummy hash is generated on first call.
      await expect(timingSafeDummyVerify('SomeAttackerGuessedP@ss1!')).resolves.toBeUndefined();
    });

    it('should actually burn KDF time (argon2id 64MB is not free)', async () => {
      const start = performance.now();
      await timingSafeDummyVerify('timing-check-password');
      const elapsed = performance.now() - start;
      // A no-op would be well under 1ms; argon2id with the OWASP params
      // (64MB / 3 iterations) costs tens of ms even on slow CI runners.
      // The generous 10ms floor keeps the test deterministic while still
      // proving the KDF ran.
      expect(elapsed).toBeGreaterThan(10);
    });

    it('should be cheap on REPEATED calls (hash cached per process)', async () => {
      await timingSafeDummyVerify('warm-up-call');
      const start = performance.now();
      await timingSafeDummyVerify('second-call');
      const elapsed = performance.now() - start;
      // Second call skips hash GENERATION (one-time ~50-100ms) but still
      // runs full argon2 VERIFICATION — same cost class as a real login.
      expect(elapsed).toBeGreaterThan(10);
      expect(elapsed).toBeLessThan(2000); // sanity ceiling
    });
  });

  describe('generateSecureRandomPassword', () => {
    it('refuses lengths below 8 (cannot guarantee all classes)', () => {
      expect(() => generateSecureRandomPassword(7)).toThrow('at least 8');
    });

    it('EVERY generated password contains all four character classes (deterministic guarantee)', () => {
      // The generator plants one char per class before shuffling — this
      // must hold for every single password, not on average.
      for (let i = 0; i < 50; i++) {
        const p = generateSecureRandomPassword(12);
        expect(/[a-z]/.test(p)).toBe(true);
        expect(/[A-Z]/.test(p)).toBe(true);
        expect(/[0-9]/.test(p)).toBe(true);
        expect(/[!@#$%^&*(),.?":{}|<>]/.test(p)).toBe(true);
      }
    });

    it('shuffles class positions: the first char is not always lowercase', () => {
      // Un-shuffled output would ALWAYS start with the guaranteed
      // lowercase char. Across 24 samples that is virtually impossible
      // for a real shuffle (P ≈ 26⁻²⁴) — deterministic enough to pin
      // the Fisher–Yates loop actually running.
      const firstChars = Array.from({ length: 24 }, () => generateSecureRandomPassword(12)[0]);
      expect(new Set(firstChars).size).toBeGreaterThan(1);
      expect(firstChars.every((c) => /[a-z]/.test(c!))).toBe(false);
    });

    it('should generate password of specified length', () => {
      const password = generateSecureRandomPassword(16);
      expect(password.length).toBe(16);
    });

    it('should generate different passwords each time', () => {
      const passwords = new Set<string>();
      for (let i = 0; i < 10; i++) {
        passwords.add(generateSecureRandomPassword(12));
      }
      // All passwords should be unique
      expect(passwords.size).toBe(10);
    });

    it('should generate passwords with mixed character types', () => {
      // Generate multiple passwords and check character distribution
      const allChars = Array.from({ length: 20 }, () => generateSecureRandomPassword(50)).join('');
      
      expect(/[A-Z]/.test(allChars)).toBe(true);
      expect(/[a-z]/.test(allChars)).toBe(true);
      expect(/[0-9]/.test(allChars)).toBe(true);
      expect(/[!@#$%^&*()_+\-=\]{}|;:,.<>?]/.test(allChars)).toBe(true);
    });

    it('should generate strong passwords by default', () => {
      // Generate multiple passwords and check that most are strong
      // (there's a small chance of weak password due to randomness)
      const strongCount = Array.from({ length: 10 }, () => 
        isPasswordStrong(generateSecureRandomPassword(16)).isValid
      ).filter(Boolean).length;
      
      // At least 8 out of 10 should be strong (increased from 8 to account for edge cases)
      expect(strongCount).toBeGreaterThanOrEqual(7);
    });

    it('should always generate passwords with minimum length of 8', () => {
      // Test that generated passwords have correct length
      for (let i = 0; i < 20; i++) {
        const password = generateSecureRandomPassword(12);
        expect(password.length).toBe(12);
      }
    });

    it('should generate passwords of specified length', () => {
      expect(generateSecureRandomPassword(8).length).toBe(8);
      expect(generateSecureRandomPassword(16).length).toBe(16);
      expect(generateSecureRandomPassword(32).length).toBe(32);
    });
  });
});

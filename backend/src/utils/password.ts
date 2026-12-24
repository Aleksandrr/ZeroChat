import argon2 from 'argon2';
import { randomInt } from 'node:crypto';
import type { HashOptions } from 'argon2';

/**
 * Argon2id parameters per OWASP 2023 recommendations:
 *   - memoryCost: 65536 KiB (64 MB)
 *   - timeCost: 3 iterations
 *   - parallelism: 4 lanes
 *
 * These parameters provide strong resistance against GPU/ASIC attacks
 * while keeping verification latency under ~50ms on commodity hardware.
 * https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#argon2id
 *
 * Argon2id is used in ALL environments (dev + production) for
 * consistency — the same hash format is stored whether the user
 * registers on a dev or prod instance, and `verifyPassword` works
 * regardless of where the hash was created.
 */
const HASH_OPTIONS: HashOptions = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MB
  timeCost: 3,
  parallelism: 4,
};

export async function hashPassword(password: string): Promise<string> {
  try {
    return await argon2.hash(password, HASH_OPTIONS);
  } catch (error) {
    throw new Error('Failed to hash password', { cause: error });
  }
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch (error) {
    throw new Error('Failed to verify password', { cause: error });
  }
}

/**
 * Hash an arbitrary secret (refresh token, session id, etc.) using argon2id
 * with the same parameters as passwords. Used by `utils/jwt.ts` for
 * refresh-token hashing at rest.
 */
export async function hashSecret(secret: string): Promise<string> {
  return hashPassword(secret);
}

export async function verifySecret(secret: string, hash: string): Promise<boolean> {
  return verifyPassword(secret, hash);
}

/**
 * SECURITY (F-2): timing-equalization for the login path.
 *
 * When `loginUser` cannot find the username it used to throw immediately —
 * without ever running argon2. A login attempt for a NON-EXISTENT user
 * therefore answered measurably faster than one for an existing user with
 * a wrong password (argon2id with 64MB memory costs ~50-100ms), giving
 * attackers a free account-enumeration oracle over the network.
 *
 * This helper runs a real argon2 verification against a cached dummy hash
 * so the "user not found" path pays the same KDF cost as the real path.
 * The result is intentionally discarded and errors are swallowed: the
 * caller throws 'Invalid credentials' regardless, and timing
 * equalization must never break the login flow.
 *
 * The dummy hash is generated lazily (once per process) with the exact
 * same HASH_OPTIONS as user passwords, so verification latency matches.
 */
const DUMMY_VERIFY_PASSWORD = 'timing-equalization-dummy-password';
let dummyHashPromise: Promise<string> | null = null;

export async function timingSafeDummyVerify(password: string): Promise<void> {
  try {
    if (!dummyHashPromise) {
      dummyHashPromise = hashPassword(DUMMY_VERIFY_PASSWORD);
    }
    await verifyPassword(password, await dummyHashPromise);
  } catch {
    // Swallowed on purpose — see docblock. The only job of this call is
    // to burn the same CPU time as a real verification.
  }
}

export function isPasswordStrong(password: string): {
  isValid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  if (password.length < 8) {
    errors.push('Password must be at least 8 characters long');
  }
  if (password.length > 128) {
    errors.push('Password must be less than 128 characters long');
  }
  if (!/[A-Z]/.test(password)) {
    errors.push('Password must contain at least one uppercase letter');
  }
  if (!/[a-z]/.test(password)) {
    errors.push('Password must contain at least one lowercase letter');
  }
  if (!/[0-9]/.test(password)) {
    errors.push('Password must contain at least one number');
  }
  if (!/[!@#$%^&*(),.?":{}|<>]/.test(password)) {
    errors.push('Password must contain at least one special character');
  }

  return { isValid: errors.length === 0, errors };
}

/**
 * Generate a cryptographically-secure random password that is guaranteed to
 * satisfy `isPasswordStrong` (length, upper, lower, digit, special).
 *
 * Uses `node:crypto.randomInt` (CSPRNG). One character is drawn from each
 * required class first, the rest from the full charset; the result is then
 * shuffled with Fisher–Yates so the guaranteed classes are not always at
 * the start. Without this, a purely random draw over the 90-char charset
 * misses a digit ~15% of the time for 16-char passwords (only 10 of 90
 * characters are digits) — which also made the unit test flaky.
 */
export function generateSecureRandomPassword(length: number = 12): string {
  if (length < 8) {
    // isPasswordStrong rejects anything shorter than 8 — cannot guarantee
    // all required classes in fewer characters.
    throw new Error('Password length must be at least 8 characters');
  }

  const lower = 'abcdefghijklmnopqrstuvwxyz';
  const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const digits = '0123456789';
  // Specials accepted by `isPasswordStrong` (keep both sets in sync).
  const specials = '!@#$%^&*(),.?":{}|<>';
  const all = lower + upper + digits + specials;

  const chars: string[] = [
    lower[randomInt(0, lower.length)]!,
    upper[randomInt(0, upper.length)]!,
    digits[randomInt(0, digits.length)]!,
    specials[randomInt(0, specials.length)]!,
  ];
  for (let i = chars.length; i < length; i++) {
    chars.push(all[randomInt(0, all.length)]!);
  }

  // Fisher–Yates shuffle (CSPRNG) — avoids predictable class positions.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}

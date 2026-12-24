/**
 * Avatar at-rest unit tests (feature: encrypted avatar storage).
 *
 * The service wraps crypto-at-rest with avatar-specific semantics:
 *  - roundtrip encrypt → decrypt returns the original data-URI;
 *  - pre-migration plaintext values pass through decrypt unchanged;
 *  - a tampered / undecryptable envelope degrades to null (a damaged
 *    avatar must never break a chat-list response);
 *  - encrypt is idempotent (double encryption never happens).
 */
import { describe, expect, it, vi } from 'vitest';

import { decryptAvatarField, encryptAvatarField } from '../avatar-at-rest.js';
import { isEncrypted } from '../../utils/crypto-at-rest.js';
import { logger } from '../../utils/logger.js';

const TINY_PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('encryptAvatarField / decryptAvatarField', () => {
  it('roundtrips a data-URI through the encrypted column format', () => {
    const stored = encryptAvatarField(TINY_PNG_URI);

    expect(stored).not.toBe(TINY_PNG_URI);
    expect(isEncrypted(stored)).toBe(true);
    expect(stored.startsWith('enc:v1:')).toBe(true);
    expect(decryptAvatarField(stored)).toBe(TINY_PNG_URI);
  });

  it('is idempotent — encrypting an already-encrypted value is a no-op', () => {
    const stored = encryptAvatarField(TINY_PNG_URI);
    expect(encryptAvatarField(stored)).toBe(stored);
  });

  it('decrypt passes pre-migration plaintext through unchanged (lazy migration)', () => {
    expect(decryptAvatarField(TINY_PNG_URI)).toBe(TINY_PNG_URI);
    expect(decryptAvatarField('https://legacy.example.com/a.png')).toBe('https://legacy.example.com/a.png');
  });

  it('null / undefined / empty degrade to null', () => {
    expect(decryptAvatarField(null)).toBeNull();
    expect(decryptAvatarField(undefined)).toBeNull();
    expect(decryptAvatarField('')).toBeNull();
  });

  it('a tampered envelope degrades to null instead of throwing, and logs the damage', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const stored = encryptAvatarField(TINY_PNG_URI);
      // Flip a byte inside the ciphertext hex region.
      const parts = stored.split(':');
      const cipherHex = parts[parts.length - 1]!;
      const flipped = cipherHex.startsWith('0')
        ? cipherHex.replace(/^0/, '1')
        : cipherHex.replace(/^./, '0');
      parts[parts.length - 1] = flipped;
      const tampered = parts.join(':');

      expect(decryptAvatarField(tampered)).toBeNull();
      // The degradation is auditable: a structured warn with the error
      // message and a recognisable context string.
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(String) }),
        expect.stringContaining('Failed to decrypt avatar'),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('a malformed envelope (truncated) degrades to null', () => {
    expect(decryptAvatarField('enc:v1:only-one-part')).toBeNull();
  });
});

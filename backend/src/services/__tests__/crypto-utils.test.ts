/**
 * Unit — services/crypto-utils.ts: the base64 decoder used by the keys
 * route family (routes/keys-helpers.ts).
 *
 * History (mutation iteration #67, plan 007 «mutator»): the module's HMAC
 * signing family and legacy key-shape validators had ZERO non-test
 * importers (the HMAC request-signing flow was removed from /keys long
 * ago) and were deleted instead of being mutation-tested — testing dead
 * code would only pin it in place. See the module docblock.
 */
import { describe, expect, it } from 'vitest';

import { decodeBase64 } from '../crypto-utils.js';

describe('decodeBase64', () => {
  it('decodes standard base64 produced elsewhere', () => {
    expect([...decodeBase64('AQIDBA==')]).toEqual([1, 2, 3, 4]);
  });

  it('roundtrips arbitrary bytes encoded with Buffer.toString', () => {
    const bytes = Array.from({ length: 64 }, (_, i) => 1 + (i % 251));
    const encoded = Buffer.from(bytes).toString('base64');
    const decoded = decodeBase64(encoded);
    expect(decoded.length).toBe(64);
    expect([...decoded]).toEqual(bytes);
  });

  it('returns an empty buffer for the empty string (lenient Node semantics)', () => {
    // Node's Buffer.from(x, 'base64') never throws — it strips invalid
    // characters. The validators built on top must handle this themselves
    // (shape checks), which is why this leniency is pinned explicitly.
    expect(decodeBase64('').length).toBe(0);
  });
});

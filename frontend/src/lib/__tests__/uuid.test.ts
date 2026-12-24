/**
 * uuid() helper tests — the randomUUID polyfill from the DevOps report §2:
 * must produce a valid v4 UUID even when crypto.randomUUID is missing
 * (plain-HTTP-by-IP deployments are NOT secure contexts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { uuid } from '@/lib/utils/uuid';

const V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const realCrypto = globalThis.crypto;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('uuid() with full crypto (secure context)', () => {
  it('returns a valid v4 UUID', () => {
    expect(uuid()).toMatch(V4_RE);
  });

  it('returns unique values', () => {
    const seen = new Set(Array.from({ length: 1000 }, () => uuid()));
    expect(seen.size).toBe(1000);
  });
});

describe('uuid() without crypto.randomUUID (HTTP-by-IP deployment)', () => {
  it('falls back to getRandomValues and still yields valid v4 UUIDs', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: realCrypto.getRandomValues.bind(realCrypto),
    });
    expect(uuid()).toMatch(V4_RE);
    const seen = new Set(Array.from({ length: 1000 }, () => uuid()));
    expect(seen.size).toBe(1000);
  });
});

describe('uuid() without any WebCrypto (ancient webviews)', () => {
  it('falls back to Math.random and still yields valid v4 UUIDs', () => {
    vi.stubGlobal('crypto', {});
    expect(uuid()).toMatch(V4_RE);
    const seen = new Set(Array.from({ length: 1000 }, () => uuid()));
    expect(seen.size).toBe(1000);
  });
});

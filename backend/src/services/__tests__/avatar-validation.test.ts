/**
 * Avatar data-URI validation unit tests (feature: avatar system).
 */
import { describe, expect, it } from 'vitest';

import {
  AVATAR_MAX_BASE64_LENGTH,
  avatarValidationError,
  validateAvatar,
} from '../avatar-validation.js';

/** Minimal 1x1 PNG (base64) — valid magic bytes. */
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_URI = `data:image/png;base64,${TINY_PNG_BASE64}`;

/** Minimal GIF87a (base64) — 'GIF87a' + tiny logical screen. */
const TINY_GIF_BASE64 = 'R0lGODdhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=';

/** Minimal JPEG SOI + APP0 JFIF (base64). */
const TINY_JPEG_BASE64 = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==';

/** 'RIFF....WEBP' header + VP8 minimal chunk (base64). */
const TINY_WEBP_BASE64 = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';

/** Base64 of 'hello' — NOT an image. */
const NOT_AN_IMAGE_BASE64 = 'aGVsbG8=';

describe('validateAvatar', () => {
  it('accepts a well-formed PNG data URI', () => {
    const result = validateAvatar(TINY_PNG_URI);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.mime).toBe('image/png');
      expect(result.dataUri).toBe(TINY_PNG_URI);
    }
  });

  it('accepts a GIF data URI', () => {
    const result = validateAvatar(`data:image/gif;base64,${TINY_GIF_BASE64}`);
    expect(result.ok).toBe(true);
  });

  it('accepts a JPEG data URI', () => {
    const result = validateAvatar(`data:image/jpeg;base64,${TINY_JPEG_BASE64}`);
    expect(result.ok).toBe(true);
  });

  it('accepts a WebP data URI', () => {
    const result = validateAvatar(`data:image/webp;base64,${TINY_WEBP_BASE64}`);
    expect(result.ok).toBe(true);
  });

  it('treats null/undefined/empty string as a semantic clear', () => {
    expect(validateAvatar(null)).toEqual({ ok: false, reason: 'empty' });
    expect(validateAvatar(undefined)).toEqual({ ok: false, reason: 'empty' });
    expect(validateAvatar('')).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects non-string values', () => {
    expect(validateAvatar(42).ok).toBe(false);
    expect(validateAvatar({}).ok).toBe(false);
  });

  it('rejects external URLs', () => {
    const result = validateAvatar('https://example.com/avatar.png');
    expect(result).toEqual({ ok: false, reason: 'bad-shape' });
  });

  it('rejects SVG (script vector)', () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`;
    expect(validateAvatar(svg)).toEqual({ ok: false, reason: 'bad-shape' });
  });

  it('rejects javascript: URIs', () => {
    expect(validateAvatar('javascript:alert(1)')).toEqual({ ok: false, reason: 'bad-shape' });
  });

  it('rejects data URIs with a lying MIME label (PNG bytes labeled as webp)', () => {
    const result = validateAvatar(`data:image/webp;base64,${TINY_PNG_BASE64}`);
    expect(result).toEqual({ ok: false, reason: 'magic-mismatch' });
  });

  it('rejects non-image payloads inside a data URI', () => {
    const result = validateAvatar(`data:image/png;base64,${NOT_AN_IMAGE_BASE64}`);
    expect(result).toEqual({ ok: false, reason: 'magic-mismatch' });
  });

  it('rejects corrupted base64 (illegal characters — caught by the strict shape regex)', () => {
    const result = validateAvatar('data:image/png;base64,!!!not-base64!!!');
    expect(result).toEqual({ ok: false, reason: 'bad-shape' });
  });

  it('rejects base64 whose length is not a multiple of 4', () => {
    const bad = 'iVBORw0KGgo'; // 11 chars
    const result = validateAvatar(`data:image/png;base64,${bad}`);
    expect(result).toEqual({ ok: false, reason: 'bad-base64' });
  });

  it('rejects payloads over the size cap', () => {
    const hugeBase64 = 'A'.repeat(AVATAR_MAX_BASE64_LENGTH + 4);
    const result = validateAvatar(`data:image/png;base64,${hugeBase64}`);
    expect(result).toEqual({ ok: false, reason: 'too-large' });
  });

  it('rejects data URIs with extra parameters (e.g. charset)', () => {
    const result = validateAvatar(`data:image/png;charset=utf-8;base64,${TINY_PNG_BASE64}`);
    expect(result).toEqual({ ok: false, reason: 'bad-shape' });
  });

  // ---- magic-byte integrity matrix (mutation iter #67) -------------------
  // Every sniffed type must verify ALL of its signature bytes: corrupting
  // ANY single signature byte (each position, one at a time) must yield
  // 'magic-mismatch'. Per-operand mutants (byte check → true) are only
  // killed by corrupting THAT byte.
  const b64 = (bytes: number[]): string => Buffer.from(bytes).toString('base64');
  const uri = (mime: string, payload: string): string => `data:${mime};base64,${payload}`;

  interface MagicCase {
    mime: string;
    bytes: number[];
    positions: number[];
  }
  const MAGIC_CASES: MagicCase[] = [
    // PNG: 89 50 4E 47 0D 0A 1A 0A (bytes 0-7; 8-11 are the IHDR length)
    { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0], positions: [0, 1, 2, 3, 4, 5, 6, 7] },
    // JPEG: FF D8 FF (bytes 0-2)
    { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1], positions: [0, 1, 2] },
    // GIF: 'GIF8' (bytes 0-3; 4-5 are the version 87a/89a)
    { mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0], positions: [0, 1, 2, 3] },
    // WebP: 'RIFF' (0-3) + size (4-7) + 'WEBP' (8-11)
    { mime: 'image/webp', bytes: [0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], positions: [0, 1, 2, 3, 8, 9, 10, 11] },
  ];

  it('every signature byte is load-bearing (corrupt each position one at a time)', () => {
    for (const { mime, bytes, positions } of MAGIC_CASES) {
      for (const pos of positions) {
        const corrupted = [...bytes];
        corrupted[pos] = (corrupted[pos]! + 1) & 0xff;
        const result = validateAvatar(uri(mime, b64(corrupted)));
        expect(result, `${mime} signature byte ${pos} corrupted`).toEqual({ ok: false, reason: 'magic-mismatch' });
      }
    }
  });

  it('a 4-byte "GIF8" payload is too short to sniff (length guard fires before byte checks)', () => {
    // With the length check mutated away this would sniff as image/gif and
    // be accepted; the guard must reject it first.
    const tiny = [0x47, 0x49, 0x46, 0x38];
    expect(validateAvatar(uri('image/gif', b64(tiny)))).toEqual({ ok: false, reason: 'magic-mismatch' });
  });

  it('sniffs a 12-byte RIFF....WEBP buffer EXACTLY at the length boundary', () => {
    // 'RIFF' + u32 size + 'WEBP' is exactly 12 bytes: the minimum-length
    // guard must be a strict `< 12`, not `<= 12`.
    const webp = [0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
    expect(validateAvatar(uri('image/webp', b64(webp)))).toEqual({ ok: true, mime: 'image/webp', dataUri: uri('image/webp', b64(webp)) });
  });

  it('rejects an 11-byte payload as too short to sniff', () => {
    const short = [0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42];
    expect(validateAvatar(uri('image/webp', b64(short)))).toEqual({ ok: false, reason: 'magic-mismatch' });
  });
});

describe('avatarValidationError', () => {
  it('returns a non-empty RU message for every failure code', () => {
    const codes = ['not-string', 'bad-shape', 'bad-base64', 'too-large', 'bad-mime', 'magic-mismatch'] as const;
    for (const code of codes) {
      expect(avatarValidationError(code).length).toBeGreaterThan(5);
    }
  });
});

/**
 * Unit tests for the lazy QR matrix builder (lib/qr/qr-render.ts,
 * QR safety numbers feature 2026-12-23).
 *
 * The matrix is what the SVG renderer draws. These tests pin the
 * structural invariants of a QR code so a broken encoder upgrade fails
 * loudly instead of rendering an unscannable pattern.
 */

import { describe, expect, it } from 'vitest';

import { buildQrMatrix } from '../qr-render';

/** 74-byte scannable-fingerprint-shaped payload (arbitrary bytes). */
const fingerprint = new Uint8Array(74).map((_, i) => (i * 37 + 11) % 256);

describe('buildQrMatrix', () => {
  it('produces a square matrix', async () => {
    const { modules, count } = await buildQrMatrix(fingerprint);
    expect(count).toBeGreaterThan(20); // 74 bytes @ ECC M → version 4+ (33+)
    expect(modules).toHaveLength(count);
    for (const row of modules) {
      expect(row).toHaveLength(count);
    }
  });

  it('is deterministic for the same input', async () => {
    const a = await buildQrMatrix(fingerprint);
    const b = await buildQrMatrix(fingerprint);
    expect(a.modules).toEqual(b.modules);
  });

  it('differs for different input', async () => {
    const a = await buildQrMatrix(fingerprint);
    const other = new Uint8Array(fingerprint);
    other[0] = (other[0]! + 1) % 256;
    const b = await buildQrMatrix(other);
    expect(a.modules).not.toEqual(b.modules);
  });

  it('contains the three finder patterns (top-left, top-right, bottom-left)', async () => {
    const { modules, count } = await buildQrMatrix(fingerprint);
    // Finder pattern (7×7): a dark 1-module ring at the border, white ring
    // inside, 3×3 dark core. Check the outer border of the top-left finder.
    const finderBorderDark = (base: [number, number]) => {
      const [r, c] = base;
      // Corners of the 7×7 square must be dark.
      expect(modules[r]?.[c]).toBe(true);
      expect(modules[r]?.[c + 6]).toBe(true);
      expect(modules[r + 6]?.[c]).toBe(true);
      expect(modules[r + 6]?.[c + 6]).toBe(true);
      // The center 3×3 core must be dark.
      expect(modules[r + 3]?.[c + 3]).toBe(true);
      // The single-module white ring: (1,1) must be light.
      expect(modules[r + 1]?.[c + 1]).toBe(false);
    };
    finderBorderDark([0, 0]);
    finderBorderDark([0, count - 7]);
    finderBorderDark([count - 7, 0]);
  });

  it('handles high bytes (latin1 byte-mode conversion)', async () => {
    const highBytes = new Uint8Array([0x00, 0x7f, 0x80, 0xff, 0xfe, 0x41]);
    const { count } = await buildQrMatrix(highBytes);
    expect(count).toBeGreaterThan(0);
  });
});

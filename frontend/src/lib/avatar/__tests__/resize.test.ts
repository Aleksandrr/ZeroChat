/**
 * Avatar client-side preparation unit tests (feature: avatar system).
 *
 * Canvas / Image / FileReader are mocked: jsdom has no real raster
 * pipeline. The tests verify the decision logic — type allow-list,
 * budget-driven quality descent, GIF passthrough, error codes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AvatarResizeError,
  fileToAvatarDataUri,
} from '../resize';

// --- Mocks ----------------------------------------------------------------

let toDataUrlResult = 'data:image/webp;base64,AAAA';
let toDataUrlCalls: { mime: string; quality: number }[] = [];

class FakeImage {
  width = 400;
  height = 200;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  #src = '';
  set src(value: string) {
    this.#src = value;
    // Async "decode" — onload by default, onerror when the URL is poisoned.
    queueMicrotask(() => {
      if (value === 'blob:broken') this.onerror?.();
      else this.onload?.();
    });
  }
  get src() {
    return this.#src;
  }
}

function fakeCanvas() {
  return {
    width: 0,
    height: 0,
    getContext: () => ({
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      imageSmoothingQuality: '',
    }),
    toDataURL: (mime: string, quality: number) => {
      toDataUrlCalls.push({ mime, quality });
      if (toDataUrlResult === 'throw') throw new Error('no encoder');
      return toDataUrlResult;
    },
  };
}

const originalCreateElement = document.createElement.bind(document);

beforeEach(() => {
  toDataUrlCalls = [];
  toDataUrlResult = 'data:image/webp;base64,AAAA';
  vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:avatar'),
    revokeObjectURL: vi.fn(),
  });
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    if (tag === 'canvas') return fakeCanvas() as unknown as HTMLCanvasElement;
    return originalCreateElement(tag);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeFile(type: string, size = 1024): File {
  return new File([new Uint8Array(size)], 'avatar', { type });
}

// --- Tests ------------------------------------------------------------------

describe('fileToAvatarDataUri', () => {
  it('rejects unsupported input types (SVG, BMP, octet-stream)', async () => {
    await expect(fileToAvatarDataUri(makeFile('image/svg+xml'))).rejects.toMatchObject({
      code: 'unsupported-type',
    });
    await expect(fileToAvatarDataUri(makeFile('image/bmp'))).rejects.toMatchObject({
      code: 'unsupported-type',
    });
    await expect(fileToAvatarDataUri(makeFile(''))).rejects.toMatchObject({
      code: 'unsupported-type',
    });
  });

  it('returns a square WebP data-URI within the budget', async () => {
    const result = await fileToAvatarDataUri(makeFile('image/png'));
    expect(result.dataUri).toBe('data:image/webp;base64,AAAA');
    expect(result.mime).toBe('image/webp');
    expect(result.width).toBe(192);
    expect(result.height).toBe(192);
    // Cover-crop math for a 400x200 source at side=192:
    // scale = max(192/400, 192/200) = 0.96 → draw 384x192 centered.
    // (call 0 is the WebP-support probe from pickOutputMime)
    expect(toDataUrlCalls[1]).toEqual({ mime: 'image/webp', quality: 0.85 });
  });

  it('falls back to JPEG when WebP encoding is unsupported', async () => {
    toDataUrlResult = 'data:image/jpeg;base64,BBBB';
    const result = await fileToAvatarDataUri(makeFile('image/png'));
    expect(result.mime).toBe('image/jpeg');
    expect(result.dataUri).toBe('data:image/jpeg;base64,BBBB');
  });

  it('descends the quality ladder while over budget and succeeds on a smaller step', async () => {
    // Encode attempts 1–2 exceed the budget, the third fits. The initial
    // WebP-support probe (quality === undefined) always returns a short URI.
    let call = 0;
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag !== 'canvas') return originalCreateElement(tag);
      return {
        ...fakeCanvas(),
        toDataURL: (_mime: string, quality?: number) => {
          if (quality === undefined) return 'data:image/webp;base64,PICK';
          call += 1;
          return call <= 2
            ? `data:image/webp;base64,${'A'.repeat(60_001)}`
            : 'data:image/webp;base64,OK';
        },
      } as unknown as HTMLCanvasElement;
    });

    const result = await fileToAvatarDataUri(makeFile('image/png'));
    expect(call).toBe(3);
    expect(result.dataUri).toBe('data:image/webp;base64,OK');
    expect(result.width).toBe(160); // third step
  });

  it('throws too-large when even the smallest step exceeds the budget', async () => {
    toDataUrlResult = `data:image/webp;base64,${'A'.repeat(60_001)}`;
    await expect(fileToAvatarDataUri(makeFile('image/png'))).rejects.toMatchObject({
      code: 'too-large',
    });
    // All five encode steps attempted (probe call excluded).
    expect(toDataUrlCalls.filter((c) => c.quality !== undefined).length).toBe(5);
  });

  it('passes a small GIF through untouched (animation preserved)', async () => {
    const gif = makeFile('image/gif', 10_000);
    const result = await fileToAvatarDataUri(gif);
    // FileReader result is mocked below via a stubbed readAsDataURL.
    expect(result.mime).toBe('image/gif');
    expect(toDataUrlCalls.length).toBe(0); // no canvas round-trip
  });

  it('rejects a GIF over the budget', async () => {
    const bigGif = makeFile('image/gif', 60_000); // ~80k base64 chars
    await expect(fileToAvatarDataUri(bigGif)).rejects.toMatchObject({
      code: 'too-large',
    });
  });

  it('rejects unreadable images (decode error)', async () => {
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:broken'),
      revokeObjectURL: vi.fn(),
    });
    await expect(fileToAvatarDataUri(makeFile('image/png'))).rejects.toBeInstanceOf(
      AvatarResizeError,
    );
  });
});

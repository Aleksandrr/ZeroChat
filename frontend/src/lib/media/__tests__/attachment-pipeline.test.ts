import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the upload service — the pipeline calls it during streaming.
const { uploadMediaMock } = vi.hoisted(() => ({
  uploadMediaMock: vi.fn(async (blob: Blob) => ({
    mediaId: `media-${blob.size}`,
    size: blob.size,
    sha256: 'deadbeef',
  })),
}));
vi.mock('@/services/media', () => ({
  uploadMedia: uploadMediaMock,
  MediaError: class extends Error {},
}));

import {
  buildEncryptedContentAttachments,
  buildEnvelopeAttachments,
  enforceFrameBudget,
  FRAME_BUDGET_BYTES,
  INLINE_THRESHOLD_BYTES,
  type PipelineEntry,
  shouldStreamBySize,
  streamAttachmentEntry,
} from '@/lib/media/attachment-pipeline';
import { resetMediaResolverForTests } from '@/lib/media/media-resolver';

function entry(overrides: Partial<PipelineEntry> = {}): PipelineEntry {
  return {
    id: 'att-1',
    type: 'file',
    fileName: 'video.mp4',
    size: 1000,
    mimeType: 'video/mp4',
    contentHash: 'hash-1',
    ...overrides,
  };
}

beforeEach(() => {
  uploadMediaMock.mockClear();
  resetMediaResolverForTests();
});

describe('attachment-pipeline (audit rec. P1-2)', () => {
  it('streams files above the 5 MB inline threshold', () => {
    expect(shouldStreamBySize(5 * 1024 * 1024 + 1)).toBe(true);
    expect(shouldStreamBySize(5 * 1024 * 1024)).toBe(false);
    expect(shouldStreamBySize(1024)).toBe(false);
  });

  it('envelope NEVER contains key material (server-visible layer)', () => {
    const streamed = entry({
      mediaId: 'media-123',
      mediaKey: 'SUPER-SECRET-KEY',
      mediaIv: 'SECRET-IV',
    });
    const envelope = buildEnvelopeAttachments([streamed]);
    expect(envelope).toEqual([
      { id: 'att-1', type: 'file', size: 1000, mimeType: 'video/mp4', mediaId: 'media-123' },
    ]);
    const serialized = JSON.stringify(envelope);
    expect(serialized).not.toContain('SUPER-SECRET-KEY');
    expect(serialized).not.toContain('SECRET-IV');
    expect(serialized).not.toContain('mediaKey');
    expect(serialized).not.toContain('mediaIv');
  });

  it('envelope maps voice → audio for the legacy type union', () => {
    const envelope = buildEnvelopeAttachments([entry({ type: 'voice', mediaId: 'm1' })]);
    expect(envelope[0]?.type).toBe('audio');
  });

  it('encrypted content carries key material for streamed entries only', () => {
    const streamed = entry({ mediaId: 'm1', mediaKey: 'K', mediaIv: 'IV' });
    const inline = entry({ id: 'att-2', contentHash: 'hash-2', data: 'aGVsbG8=' });

    const content = buildEncryptedContentAttachments([streamed, inline]);
    expect(content[0]).toMatchObject({ mediaId: 'm1', mediaKey: 'K', mediaIv: 'IV' });
    expect(content[0]?.data).toBeUndefined();
    expect(content[1]).toMatchObject({ data: 'aGVsbG8=' });
    expect(content[1]?.mediaId).toBeUndefined();
  });

  it('enforceFrameBudget converts the largest inline entry first', async () => {
    const big = entry({
      id: 'big',
      size: 9 * 1024 * 1024,
      contentHash: 'hash-big',
      blob: new Blob([new ArrayBuffer(32)]),
    });
    const small = entry({
      id: 'small',
      size: 1024,
      contentHash: 'hash-small',
      data: 'aGk=',
    });

    // 9 MB × 3 devices × 1.4 ≈ 38 MB > 20 MB budget → `big` must be streamed.
    await enforceFrameBudget([big, small], 3);

    // The mock receives the CIPHERTEXT (32-byte plaintext + 16-byte GCM tag).
    expect(big.mediaId).toBe('media-48');
    expect(big.data).toBeUndefined();
    expect(uploadMediaMock).toHaveBeenCalledTimes(1);
    // The small inline entry is untouched.
    expect(small.mediaId).toBeUndefined();
    expect(small.data).toBe('aGk=');
  });

  it('no conversion when the fan-out already fits the budget', async () => {
    const a = entry({ id: 'a', size: 1024, contentHash: 'h1', data: 'aGk=' });
    await enforceFrameBudget([a], 10);
    expect(uploadMediaMock).not.toHaveBeenCalled();
    expect(a.mediaId).toBeUndefined();
  });

  it('budget constants are consistent with the 25 MB server cap', () => {
    expect(FRAME_BUDGET_BYTES).toBeLessThan(25 * 1024 * 1024);
    expect(INLINE_THRESHOLD_BYTES).toBe(5 * 1024 * 1024);
  });

  it('streamed plaintext is cached locally for the own-message echo', async () => {
    const plaintext = new Blob(['plain-bytes']);
    const e = entry({ blob: plaintext, size: 6 * 1024 * 1024, contentHash: 'h-b' });
    await streamAttachmentEntry(e);

    // The pipeline cached the original blob — the resolver picks it up
    // without a network roundtrip (no upload/download mocks involved).
    const { resolveAttachmentData } = await import('@/lib/media/media-resolver');
    const resolved = await resolveAttachmentData(e);
    expect(resolved).not.toBeNull();
    if (resolved) {
      expect(new TextDecoder().decode(resolved)).toBe('plain-bytes');
    }
  });
});

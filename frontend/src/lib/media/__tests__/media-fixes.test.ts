/**
 * Media fixes unit tests:
 *   - voice/videoNote recording detection (filename prefixes)
 *   - videoNeedsCompression decision logic (FFmpeg.wasm gate)
 *   - computeWaveform peak extraction (mocked AudioContext)
 *   - voice passthrough keeps Opus (no MP3 re-encode)
 *   - small mp4 skips compression
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as CompressionModule from '@/lib/media/compression';

// jsdom never fires video metadata events — reject fast instead of the 4s guard.
vi.mock('@/lib/media/compression', async (importOriginal) => {
  const actual = await importOriginal<typeof CompressionModule>();
  return {
    ...actual,
    getVideoMetadata: vi.fn().mockRejectedValue(new Error('no video decoder in jsdom')),
  };
});

import {
  DEFAULT_VIDEO_COMPRESSION_OPTIONS,
  videoNeedsCompression,
} from '@/lib/media/compression';
import {
  isVideoNoteRecording,
  isVoiceRecording,
  processFileForSending,
} from '@/lib/media/file-processor';
import { computeWaveform, resetWaveformContextForTests } from '@/lib/media/waveform';

const OPTS = {
  maxWidth: DEFAULT_VIDEO_COMPRESSION_OPTIONS.maxWidth,
  maxHeight: DEFAULT_VIDEO_COMPRESSION_OPTIONS.maxHeight,
};

describe('recording detection (voice / videoNote)', () => {
  it('recognizes voice recordings by voice- prefix regardless of extension', () => {
    expect(isVoiceRecording(new File([], 'voice-123.webm', { type: 'audio/webm' }))).toBe(true);
    expect(isVoiceRecording(new File([], 'voice-42.mp4', { type: 'audio/mp4' }))).toBe(true);
    expect(isVoiceRecording(new File([], 'song.mp3', { type: 'audio/mpeg' }))).toBe(false);
    expect(isVoiceRecording(new File([], 'voiceover.txt', { type: 'text/plain' }))).toBe(false);
  });

  it('recognizes round video notes by videonote- prefix', () => {
    expect(isVideoNoteRecording(new File([], 'videonote-999.webm', { type: 'video/webm' }))).toBe(true);
    expect(isVideoNoteRecording(new File([], 'video-999.webm', { type: 'video/webm' }))).toBe(false);
    expect(isVideoNoteRecording(new File([], 'vacation.mp4', { type: 'video/mp4' }))).toBe(false);
  });
});

describe('videoNeedsCompression', () => {
  it('webm above the half-megabyte floor transcodes (iOS can not play VP8/VP9)', () => {
    expect(videoNeedsCompression({ size: 600 * 1024, type: 'video/webm' }, { width: 480, height: 480 }, OPTS)).toBe(true);
  });

  it('tiny webm passes through (not worth the wasm load)', () => {
    expect(videoNeedsCompression({ size: 100 * 1024, type: 'video/webm' }, { width: 480, height: 480 }, OPTS)).toBe(false);
  });

  it('small mp4 within caps passes through untouched', () => {
    expect(videoNeedsCompression({ size: 5 * 1024 * 1024, type: 'video/mp4', name: 'a.mp4' }, { width: 1280, height: 720 }, OPTS)).toBe(false);
  });

  it('oversized resolution always transcodes, even mp4', () => {
    expect(videoNeedsCompression({ size: 2 * 1024 * 1024, type: 'video/mp4' }, { width: 1920, height: 1080 }, OPTS)).toBe(true);
  });

  it('large non-mp4 video transcodes by size alone', () => {
    expect(videoNeedsCompression({ size: 11 * 1024 * 1024, type: 'video/quicktime', name: 'b.mov' }, { width: 640, height: 480 }, OPTS)).toBe(true);
  });

  it('missing metadata falls back to size/type signals only', () => {
    expect(videoNeedsCompression({ size: 100 * 1024, type: 'video/webm' }, null, OPTS)).toBe(false);
    expect(videoNeedsCompression({ size: 700 * 1024, type: 'video/webm' }, undefined, OPTS)).toBe(true);
  });
});

describe('computeWaveform (mocked AudioContext)', () => {
  const RealAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;

  function mockAudioContext(decode: (buf: ArrayBuffer) => unknown) {
    const Ctor = class {
      state = 'running';
      decodeAudioData = vi.fn().mockImplementation((buf: ArrayBuffer) => decode(buf));
      close = vi.fn();
    };
    (globalThis as { AudioContext?: unknown }).AudioContext = Ctor;
    if (typeof globalThis.window !== 'undefined') {
      (globalThis.window as unknown as { AudioContext: unknown }).AudioContext = Ctor;
    }
  }

  beforeEach(() => {
    resetWaveformContextForTests();
    (globalThis as { AudioContext?: unknown }).AudioContext = RealAudioContext;
    if (typeof globalThis.window !== 'undefined') {
      (globalThis.window as unknown as { AudioContext: unknown }).AudioContext = RealAudioContext;
    }
  });

  it('extracts normalized peaks and duration', async () => {
    const n = 4800;
    const data = new Float32Array(n);
    for (let i = 0; i < n; i++) data[i] = Math.sin(i / 20) * 0.5;
    mockAudioContext(async () => ({
      numberOfChannels: 1,
      length: n,
      duration: 0.1,
      sampleRate: 48000,
      getChannelData: () => data,
    }));

    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
    const result = await computeWaveform(blob, 40);

    expect(result).not.toBeNull();
    expect(result!.peaks).toHaveLength(40);
    // Normalization: the loudest bar is ~1
    expect(Math.max(...result!.peaks)).toBeCloseTo(1, 1);
    // All peaks within 0..1
    for (const p of result!.peaks) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
    expect(result!.duration).toBe(0.1);
  });

  it('returns null on decode failure (player falls back to slider)', async () => {
    mockAudioContext(async () => { throw new Error('bad codec'); });
    const result = await computeWaveform(new Blob([new Uint8Array([1])]));
    expect(result).toBeNull();
  });

  it('returns null for empty blobs without touching the decoder', async () => {
    const decode = vi.fn();
    mockAudioContext((_) => decode());
    expect(await computeWaveform(new Blob([]))).toBeNull();
    expect(decode).not.toHaveBeenCalled();
  });
});

describe('processFileForSending media fix behavior', () => {
  it('voice recordings pass through untouched (no MP3 bloat)', async () => {
    const bytes = new Uint8Array(2048);
    const file = new File([bytes], 'voice-1.webm', { type: 'audio/webm;codecs=opus' });

    const processed = await processFileForSending(file, 'audio');

    expect(processed.mimeType).toBe('audio/webm;codecs=opus');
    expect(processed.wasCompressed).toBe(false);
    expect(processed.compressedSize).toBe(file.size);
  });

  it('audio files (non-voice) attempt MP3 conversion, not the voice shortcut', async () => {
    const file = new File([new Uint8Array(2048)], 'track.wav', { type: 'audio/wav' });
    // decodeAudioData fails in jsdom → conversion falls back to original,
    // but the voice shortcut must NOT have been taken.
    const processed = await processFileForSending(file, 'audio');
    expect(processed.mimeType).not.toBe('audio/webm;codecs=opus');
  });

  it('small mp4 videos skip the FFmpeg path entirely', async () => {
    const file = new File([new Uint8Array(2048)], 'clip.mp4', { type: 'video/mp4' });
    const processed = await processFileForSending(file, 'video');
    expect(processed.mimeType).toBe('video/mp4');
    expect(processed.fileName).toBe('clip.mp4');
    expect(processed.wasCompressed).toBe(false);
  });
});

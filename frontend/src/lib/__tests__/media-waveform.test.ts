/**
 * Recording-prefix helpers — canon generation (review #27 F-D, accepted).
 *
 * The older generation of this file asserted a `round-` prefix and a
 * `computeWaveformPeaks` export; both were superseded by the media-fixes
 * generation: the single wire standard for round video notes is
 * `videonote-`, and peak extraction lives in `computeWaveform`
 * (lib/media/waveform.ts, covered by media-fixes.test.ts). This file now
 * pins the prefix contracts and the edge cases media-fixes does not.
 */

import { describe, expect, it } from 'vitest';

import {
  isVideoNoteRecording,
  isVoiceRecording,
  VIDEO_NOTE_RECORDING_PREFIX,
  VOICE_RECORDING_PREFIX,
} from '@/lib/media';

const makeFile = (name: string, type = 'audio/webm') =>
  new File([new Uint8Array(0)], name, { type });

describe('recording prefix helpers (canon: videonote-)', () => {
  it('exports the canonical prefixes', () => {
    expect(VOICE_RECORDING_PREFIX).toBe('voice-');
    expect(VIDEO_NOTE_RECORDING_PREFIX).toBe('videonote-');
  });

  it('detects voice recordings by filename prefix', () => {
    expect(isVoiceRecording(makeFile('voice-1730000000000.webm'))).toBe(true);
    expect(isVoiceRecording(makeFile('voice-42.mp3'))).toBe(true); // prefix, any extension
    expect(isVoiceRecording(makeFile('voice.mp3'))).toBe(false); // no dash → not a recording
    expect(isVoiceRecording(makeFile('voiceover.txt', 'text/plain'))).toBe(false);
    expect(isVoiceRecording(makeFile('song.mp3'))).toBe(false);
  });

  it('detects round video notes (кружки) by the canonical prefix', () => {
    expect(isVideoNoteRecording(makeFile('videonote-1730000000000.webm', 'video/webm'))).toBe(true);
    expect(isVideoNoteRecording(makeFile('videonote-7.mp4', 'video/mp4'))).toBe(true);
    // Legacy/other shapes are NOT кружки:
    expect(isVideoNoteRecording(makeFile('video-999.webm', 'video/webm'))).toBe(false);
    expect(isVideoNoteRecording(makeFile('voice-1730000000000.webm'))).toBe(false);
    expect(isVideoNoteRecording(makeFile('vacation.mp4', 'video/mp4'))).toBe(false);
  });

  it('keeps the two prefix families mutually exclusive', () => {
    const voice = makeFile('voice-1.webm');
    const note = makeFile('videonote-1.webm', 'video/webm');
    expect(isVoiceRecording(voice)).toBe(true);
    expect(isVoiceRecording(note)).toBe(false);
    expect(isVideoNoteRecording(note)).toBe(true);
    expect(isVideoNoteRecording(voice)).toBe(false);
  });
});

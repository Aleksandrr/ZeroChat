/**
 * Waveform extraction for voice messages.
 *
 * Decodes the recorded audio (Opus/webm, mp4/aac, mp3 — anything
 * `decodeAudioData` supports) and reduces it to a fixed number of
 * normalized amplitude bars (0..1) for the Telegram-style voice
 * bubble. The peaks travel INSIDE the E2EE message content JSON
 * (attachments[].waveform) — the server never sees them.
 *
 * Failure is non-fatal: `computeWaveform` returns null and the voice
 * player falls back to the classic range-slider UI.
 */

export interface WaveformResult {
  /** Normalized peak (RMS) per bar, 0..1, length === `bars`. */
  peaks: number[];
  /** Duration in seconds (from the decoded AudioBuffer — reliable for
   *  MediaRecorder webm blobs whose <audio>.duration is Infinity). */
  duration: number;
}

const WAVEFORM_BARS = 56;

/** Shared AudioContext (browsers limit the total number of contexts). */
let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (!sharedCtx || sharedCtx.state === 'closed') {
    const Ctor = window.AudioContext
      ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedCtx = new Ctor();
  }
  return sharedCtx;
}

/** Test hook — drop the shared AudioContext memo. */
export function resetWaveformContextForTests(): void {
  sharedCtx = null;
}

/**
 * Compute waveform peaks + duration for an audio blob.
 * @param blob decoded audio (e.g. the final Opus/webm voice recording)
 * @param bars number of amplitude bars (default 56)
 * @returns null when decoding fails (unsupported codec / empty blob)
 */
export async function computeWaveform(
  blob: Blob,
  bars: number = WAVEFORM_BARS,
): Promise<WaveformResult | null> {
  if (!blob || blob.size === 0) return null;
  try {
    const arrayBuffer = await blob.arrayBuffer();
    if (arrayBuffer.byteLength === 0) return null;

    const ctx = getAudioContext();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));

    const channels = Math.min(audioBuffer.numberOfChannels, 2);
    // Average the (up to two) channels so stereo panning doesn't skew bars.
    const channelDatas: Float32Array[] = [];
    for (let ch = 0; ch < channels; ch++) {
      channelDatas.push(audioBuffer.getChannelData(ch));
    }

    const totalSamples = audioBuffer.length;
    const barsSafe = Math.max(8, Math.min(200, bars));
    const samplesPerBar = Math.max(1, Math.floor(totalSamples / barsSafe));
    const peaks: number[] = new Array(barsSafe).fill(0);

    for (let b = 0; b < barsSafe; b++) {
      const start = b * samplesPerBar;
      const end = Math.min(totalSamples, start + samplesPerBar);
      if (start >= end) { peaks[b] = 0; continue; }

      let sumSquares = 0;
      let count = 0;
      // Stride inside the bar to bound CPU on long recordings.
      const stride = Math.max(1, Math.floor((end - start) / 256));
      for (let i = start; i < end; i += stride) {
        let sample = 0;
        for (const channelData of channelDatas) {
          sample += channelData?.[i] ?? 0;
        }
        sample /= channelDatas.length;
        sumSquares += sample * sample;
        count++;
      }
      // RMS, then a mild perceptual boost (voice is quiet most of the time).
      const rms = count > 0 ? Math.sqrt(sumSquares / count) : 0;
      peaks[b] = Math.min(1, rms * 1.6);
    }

    // Normalize to the loudest bar so the waveform always fills the bubble.
    const max = Math.max(...peaks, 0.001);
    const normalized = peaks.map((p) => Math.round((p / max) * 1000) / 1000);

    return {
      peaks: normalized,
      duration: Math.round(audioBuffer.duration * 10) / 10,
    };
  } catch (error) {
    console.warn('[waveform] decode failed, falling back to slider UI:', error);
    return null;
  }
}

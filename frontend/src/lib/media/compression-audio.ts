/**
 * Audio compression — MP3 conversion via lamejs with Opus passthrough for
 * in-app voice recordings. Decomposed from lib/media/compression.ts
 * (RULES.md §1.11).
 */

/**
 * Audio compression options
 */
export interface AudioCompressionOptions {
  sampleRate: number;
  kbps: number;
  channels: number;
}

/**
 * Default compression options for audio
 */
export const DEFAULT_AUDIO_COMPRESSION_OPTIONS: AudioCompressionOptions = {
  sampleRate: 44100,
  kbps: 128,
  channels: 2,
};

/**
 * Decode audio file to AudioBuffer
 */
async function decodeAudioFile(file: File): Promise<AudioBuffer> {
  const arrayBuffer = await file.arrayBuffer();
  const audioContext = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  return audioContext.decodeAudioData(arrayBuffer);
}

/**
 * Convert AudioBuffer to Int16Array samples
 */
function audioBufferToSamples(buffer: AudioBuffer): Int16Array {
  const length = buffer.length * buffer.numberOfChannels;
  const result = new Int16Array(length);

  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < buffer.length; i++) {
      const sample = channelData[i] ?? 0;
      result[i * buffer.numberOfChannels + channel] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
  }

  return result;
}

/**
 * Convert audio file to MP3 using lamejs
 */
export async function convertAudioToMp3(
  file: File,
  options: Partial<AudioCompressionOptions> = {}
): Promise<Blob> {
  const opts = { ...DEFAULT_AUDIO_COMPRESSION_OPTIONS, ...options };

  // If already MP3, return as-is
  if (file.type === 'audio/mpeg' || file.name.endsWith('.mp3')) {
    return file;
  }

  try {
    // Dynamic import of lamejs to avoid loading it unnecessarily
    const lamejs = await import('lamejs');
    const { Mp3Encoder } = lamejs;

    // Decode audio file
    const audioBuffer = await decodeAudioFile(file);

    // Resample to target sample rate if needed
    let samples: Int16Array;
    if (audioBuffer.sampleRate !== opts.sampleRate) {
      // Simple resampling (not perfect but works)
      const ratio = opts.sampleRate / audioBuffer.sampleRate;
      const newLength = Math.floor(audioBuffer.length * ratio);
      samples = new Int16Array(newLength * audioBuffer.numberOfChannels);

      for (let i = 0; i < newLength; i++) {
        const srcIndex = Math.floor(i / ratio);
        for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
          const channelData = audioBuffer.getChannelData(channel);
          const sample = channelData[srcIndex] ?? 0;
          samples[i * audioBuffer.numberOfChannels + channel] =
            sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        }
      }
    } else {
      samples = audioBufferToSamples(audioBuffer);
    }

    // Encode to MP3
    const encoder = new Mp3Encoder(
      Math.min(opts.channels, audioBuffer.numberOfChannels),
      opts.sampleRate,
      opts.kbps
    );

    const mp3Data: Int8Array[] = [];
    const sampleBlockSize = 1152; // MP3 frame size

    // Convert interleaved samples to planar format for lamejs
    const numChannels = Math.min(opts.channels, audioBuffer.numberOfChannels);
    const numSamples = samples.length / audioBuffer.numberOfChannels;

    for (let i = 0; i < numSamples; i += sampleBlockSize) {
      const blockSize = Math.min(sampleBlockSize, numSamples - i);
      const left = new Int16Array(blockSize);
      const right = numChannels > 1 ? new Int16Array(blockSize) : left;

      for (let j = 0; j < blockSize; j++) {
        const idx = (i + j) * audioBuffer.numberOfChannels;
        const leftSample = samples[idx];
        left[j] = leftSample !== undefined ? leftSample : 0;
        if (numChannels > 1) {
          const rightSample = audioBuffer.numberOfChannels > 1 ? samples[idx + 1] : undefined;
          right[j] = rightSample !== undefined ? Number(rightSample) : Number(left[j]);
        }
      }

      const mp3Buffer = encoder.encodeBuffer(left, right);
      if (mp3Buffer.length > 0) {
        mp3Data.push(mp3Buffer);
      }
    }

    // Flush remaining data
    const finalBuffer = encoder.flush();
    if (finalBuffer.length > 0) {
      mp3Data.push(finalBuffer);
    }

    // Combine all MP3 data
    const totalLength = mp3Data.reduce((acc, buf) => acc + buf.length, 0);
    const mp3Blob = new Uint8Array(totalLength);
    let offset = 0;
    for (const buf of mp3Data) {
      mp3Blob.set(buf, offset);
      offset += buf.length;
    }

    return new Blob([mp3Blob], { type: 'audio/mpeg' });
  } catch (error) {
    console.error('Audio conversion failed:', error);
    // Return original file if conversion fails
    return file;
  }
}

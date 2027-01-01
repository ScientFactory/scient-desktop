// Normalize hardware-rate Float32 frames to 24 kHz mono 16-bit PCM WAV before IPC. Base64 preserves
// the bytes through JSON transport.

import * as Base64 from "effect/encoding/Base64";

/** Sample rate every emitted clip is resampled to before transcription. */
export const VOICE_CLIP_SAMPLE_RATE_HZ = 24_000;

const BITS_PER_SAMPLE = 16;
const BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8;
const NUM_CHANNELS = 1;
const WAV_HEADER_BYTES = 44;

/** A transcription-ready clip: WAV bytes plus their base64 projection. */
export interface VoiceWavClip {
  readonly wavBytes: Uint8Array;
  readonly base64: string;
  readonly sampleRateHz: typeof VOICE_CLIP_SAMPLE_RATE_HZ;
  readonly durationMs: number;
  /** Whether it stands clear of the microphone's own noise long enough to hold speech, if measured. */
  readonly spoken?: boolean;
}

/**
 * Encode accumulated mono frames into a 24 kHz 16-bit PCM WAV clip.
 *
 * Frames are already mono (the recorder requests a single channel), so the only
 * transforms are: concatenate → band-limit/downsample to 24 kHz → quantise to 16-bit
 * PCM → wrap in a WAV header → base64.
 */
export function encodeWavClip(
  frames: readonly Float32Array[],
  inputSampleRate: number,
): VoiceWavClip {
  const { wavBytes, durationMs } = encodeWavBytes(frames, inputSampleRate);
  return {
    wavBytes,
    base64: Base64.encode(wavBytes),
    sampleRateHz: VOICE_CLIP_SAMPLE_RATE_HZ,
    durationMs,
  };
}

/** The clip without its transport projection, for audio that waits on disk until it is sent. */
export function encodeWavBytes(frames: readonly Float32Array[], inputSampleRate: number) {
  const resampled = resampleAudio(concatFrames(frames), inputSampleRate, VOICE_CLIP_SAMPLE_RATE_HZ);
  return {
    wavBytes: encodeWav(resampled),
    durationMs: Math.round((resampled.length / VOICE_CLIP_SAMPLE_RATE_HZ) * 1000),
  };
}

/** The samples of a clip this module encoded. */
export function decodeWavSamples(wavBytes: Uint8Array): Float32Array {
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const samples = new Float32Array(
    Math.max(0, Math.floor((wavBytes.byteLength - WAV_HEADER_BYTES) / BYTES_PER_SAMPLE)),
  );
  for (let index = 0; index < samples.length; index += 1) {
    const value = view.getInt16(WAV_HEADER_BYTES + index * BYTES_PER_SAMPLE, true);
    samples[index] = value < 0 ? value / 0x8000 : value / 0x7fff;
  }
  return samples;
}

function concatFrames(frames: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const frame of frames) total += frame.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    merged.set(frame, offset);
    offset += frame.length;
  }
  return merged;
}

/**
 * Area averaging filters high-frequency noise before downsampling so it cannot fold into the speech
 * band. Resampling remains a bounded fallback when hardware ignores the requested 24 kHz rate.
 */
function resampleAudio(input: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  const safeInputRate = inputRate > 0 ? inputRate : outputRate;
  if (safeInputRate === outputRate) return input.slice();

  const outputLength = Math.max(1, Math.round((input.length * outputRate) / safeInputRate));
  const output = new Float32Array(outputLength);

  if (safeInputRate > outputRate) {
    const ratio = safeInputRate / outputRate;
    for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
      const start = outputIndex * ratio;
      const end = Math.min(input.length, (outputIndex + 1) * ratio);
      const firstInput = Math.floor(start);
      const lastInput = Math.min(input.length - 1, Math.ceil(end) - 1);
      let weightedSum = 0;
      let totalWeight = 0;
      for (let inputIndex = firstInput; inputIndex <= lastInput; inputIndex += 1) {
        const overlap = Math.max(0, Math.min(end, inputIndex + 1) - Math.max(start, inputIndex));
        weightedSum += input[inputIndex]! * overlap;
        totalWeight += overlap;
      }
      output[outputIndex] = totalWeight > 0 ? weightedSum / totalWeight : 0;
    }
    return output;
  }

  // Map output index → fractional input index across the full span so the
  // first and last samples are preserved exactly.
  const step = outputLength > 1 ? (input.length - 1) / (outputLength - 1) : 0;
  for (let i = 0; i < outputLength; i += 1) {
    const position = i * step;
    const leftIndex = Math.floor(position);
    const rightIndex = Math.min(leftIndex + 1, input.length - 1);
    const fraction = position - leftIndex;
    const left = input[leftIndex]!;
    const right = input[rightIndex]!;
    output[i] = left + (right - left) * fraction;
  }
  return output;
}

function encodeWav(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const dataSize = samples.length * BYTES_PER_SAMPLE;
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataSize);
  const view = new DataView(buffer);
  const byteRate = VOICE_CLIP_SAMPLE_RATE_HZ * NUM_CHANNELS * BYTES_PER_SAMPLE;
  const blockAlign = NUM_CHANNELS * BYTES_PER_SAMPLE;

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true); // RIFF chunk size
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size (PCM)
  view.setUint16(20, 1, true); // audio format = PCM
  view.setUint16(22, NUM_CHANNELS, true);
  view.setUint32(24, VOICE_CLIP_SAMPLE_RATE_HZ, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, BITS_PER_SAMPLE, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = WAV_HEADER_BYTES;
  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(offset, floatSampleToPcm16(samples[i]!), true);
    offset += BYTES_PER_SAMPLE;
  }
  return new Uint8Array(buffer);
}

function floatSampleToPcm16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample));
  return Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

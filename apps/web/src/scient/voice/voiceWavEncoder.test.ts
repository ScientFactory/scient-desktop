import { describe, expect, it } from "vite-plus/test";

import { VOICE_CLIP_SAMPLE_RATE_HZ, encodeWavClip } from "./voiceWavEncoder.ts";

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

describe("encodeWavClip WAV header", () => {
  const clip = encodeWavClip(
    [new Float32Array(VOICE_CLIP_SAMPLE_RATE_HZ)],
    VOICE_CLIP_SAMPLE_RATE_HZ,
  );
  const view = viewOf(clip.wavBytes);
  const dataSize = VOICE_CLIP_SAMPLE_RATE_HZ * 2; // 16-bit mono

  it("declares PCM mono 24 kHz 16-bit with correct derived fields", () => {
    expect(view.getUint32(4, true)).toBe(36 + dataSize); // RIFF chunk size
    expect(view.getUint32(16, true)).toBe(16); // fmt chunk size
    expect(view.getUint16(20, true)).toBe(1); // audio format = PCM
    expect(view.getUint16(22, true)).toBe(1); // channels
    expect(view.getUint32(24, true)).toBe(VOICE_CLIP_SAMPLE_RATE_HZ);
    expect(view.getUint32(28, true)).toBe(VOICE_CLIP_SAMPLE_RATE_HZ * 2); // byte rate
    expect(view.getUint16(32, true)).toBe(2); // block align
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    expect(view.getUint32(40, true)).toBe(dataSize);
  });
});

describe("encodeWavClip resampling", () => {
  it("halves the sample count when downsampling 48 kHz → 24 kHz", () => {
    const input = new Float32Array(48_000);
    const clip = encodeWavClip([input], 48_000);
    const sampleCount = (clip.wavBytes.length - 44) / 2;
    expect(sampleCount).toBe(24_000);
    expect(clip.durationMs).toBe(1000);
  });
});

describe("encodeWavClip samples", () => {
  it("quantises full-scale samples to the 16-bit PCM range", () => {
    const clip = encodeWavClip([new Float32Array([1, -1])], VOICE_CLIP_SAMPLE_RATE_HZ);
    const view = viewOf(clip.wavBytes);
    expect(view.getInt16(44, true)).toBe(0x7fff); // +1.0 → max positive
    expect(view.getInt16(46, true)).toBe(-0x8000); // -1.0 → max negative
  });
});

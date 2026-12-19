// SCIENT-OWNED: dictation of any length goes to the engine in pieces cut at pauses, each well
// under the per-request size, then the transcripts are joined without repeated words.

import * as Base64 from "effect/encoding/Base64";

import { VOICE_CLIP_SAMPLE_RATE_HZ, type VoiceWavClip } from "./voiceWavEncoder";

const WAV_HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = 2;
/** A recording up to this long is sent whole. */
export const DICTATION_PIECE_MAX_SECONDS = 120;
/** A longer one is cut somewhere in the last stretch before each piece's longest length. */
const SEARCH_SECONDS = 30;
/** Loudness is measured over 20 ms frames, and a pause over 300 ms of them. */
const FRAME_SAMPLES = VOICE_CLIP_SAMPLE_RATE_HZ / 50;
const PAUSE_FRAMES = 15;

function pcm16(clip: VoiceWavClip): Int16Array {
  const bytes = clip.wavBytes;
  const samples = Math.floor((bytes.byteLength - WAV_HEADER_BYTES) / BYTES_PER_SAMPLE);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pcm = new Int16Array(samples);
  for (let index = 0; index < samples; index += 1)
    pcm[index] = view.getInt16(WAV_HEADER_BYTES + index * BYTES_PER_SAMPLE, true);
  return pcm;
}

function frameEnergies(pcm: Int16Array): Float64Array {
  const frames = Math.ceil(pcm.length / FRAME_SAMPLES);
  const energies = new Float64Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    const start = frame * FRAME_SAMPLES;
    const end = Math.min(pcm.length, start + FRAME_SAMPLES);
    let sum = 0;
    for (let index = start; index < end; index += 1) sum += pcm[index]! * pcm[index]!;
    energies[frame] = sum / Math.max(1, end - start);
  }
  return energies;
}

/** The sample at the middle of the quietest pause-long run of frames in [from, to). */
function quietestCut(energies: Float64Array, fromFrame: number, toFrame: number): number {
  const last = Math.max(fromFrame, toFrame - PAUSE_FRAMES);
  let sum = 0;
  for (let frame = fromFrame; frame < fromFrame + PAUSE_FRAMES; frame += 1)
    sum += energies[frame] ?? 0;
  let best = sum;
  let bestStart = fromFrame;
  for (let start = fromFrame + 1; start <= last; start += 1) {
    sum += (energies[start + PAUSE_FRAMES - 1] ?? 0) - (energies[start - 1] ?? 0);
    // Later wins a tie, so pieces stay as long as they may.
    if (sum <= best) {
      best = sum;
      bestStart = start;
    }
  }
  return (bestStart + Math.floor(PAUSE_FRAMES / 2)) * FRAME_SAMPLES;
}

function wavClip(pcm: Int16Array): VoiceWavClip {
  const dataSize = pcm.length * BYTES_PER_SAMPLE;
  const wavBytes = new Uint8Array(WAV_HEADER_BYTES + dataSize);
  const view = new DataView(wavBytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1)
      view.setUint8(offset + index, text.charCodeAt(index));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_CLIP_SAMPLE_RATE_HZ, true);
  view.setUint32(28, VOICE_CLIP_SAMPLE_RATE_HZ * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, dataSize, true);
  for (let index = 0; index < pcm.length; index += 1)
    view.setInt16(WAV_HEADER_BYTES + index * BYTES_PER_SAMPLE, pcm[index]!, true);
  return {
    wavBytes,
    base64: Base64.encode(wavBytes),
    sampleRateHz: VOICE_CLIP_SAMPLE_RATE_HZ,
    durationMs: Math.round((pcm.length / VOICE_CLIP_SAMPLE_RATE_HZ) * 1000),
  };
}

/** The recording itself when it is short enough, otherwise its pieces in order. */
export function splitDictationClip(clip: VoiceWavClip): VoiceWavClip[] {
  const maxSamples = DICTATION_PIECE_MAX_SECONDS * VOICE_CLIP_SAMPLE_RATE_HZ;
  if (clip.durationMs <= DICTATION_PIECE_MAX_SECONDS * 1000) return [clip];
  const pcm = pcm16(clip);
  if (pcm.length <= maxSamples) return [clip];
  const energies = frameEnergies(pcm);
  const pieces: VoiceWavClip[] = [];
  let start = 0;
  while (pcm.length - start > maxSamples) {
    const fromFrame = Math.floor(
      (start + maxSamples - SEARCH_SECONDS * VOICE_CLIP_SAMPLE_RATE_HZ) / FRAME_SAMPLES,
    );
    const toFrame = Math.floor((start + maxSamples) / FRAME_SAMPLES);
    const cut = Math.min(start + maxSamples, quietestCut(energies, fromFrame, toFrame));
    pieces.push(wavClip(pcm.subarray(start, cut)));
    start = cut;
  }
  pieces.push(wavClip(pcm.subarray(start)));
  return pieces;
}

const comparable = (word: string) =>
  word
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
/** Engines repeat at most a few words across a cut. */
const MAX_SEAM_WORDS = 8;

/**
 * Joins piece transcripts in order. Words the end of one piece and the start of the next both
 * heard (two or more, ignoring case and punctuation) are kept once, as the later piece wrote them.
 */
export function joinDictationPieces(texts: readonly string[]): string {
  let joined = "";
  for (const raw of texts) {
    const text = raw.trim();
    if (!text) continue;
    if (!joined) {
      joined = text;
      continue;
    }
    const before = joined.split(/\s+/);
    const after = text.split(/\s+/);
    let overlap = 0;
    for (let size = Math.min(MAX_SEAM_WORDS, before.length, after.length); size >= 2; size -= 1) {
      const tail = before.slice(-size).map(comparable);
      const head = after.slice(0, size).map(comparable);
      if (tail.every((word, index) => word !== "" && word === head[index])) {
        overlap = size;
        break;
      }
    }
    // The later piece heard the repeated words with what follows them, so its copy is kept.
    joined = [...before.slice(0, before.length - overlap), ...after].join(" ");
  }
  return joined;
}

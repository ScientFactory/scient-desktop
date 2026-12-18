// SCIENT-OWNED: long dictation is cut at pauses, sent in pieces and joined.
import { VOICE_AUDIO_BASE64_MAX_CHARS } from "@t3tools/contracts";
import * as Base64 from "effect/encoding/Base64";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  DICTATION_PIECE_MAX_SECONDS,
  joinDictationPieces,
  splitDictationClip,
} from "./dictationPieces";
import { resetVoiceProcessingForTests, startVoiceJob, type VoiceJobInput } from "./voiceProcessing";
import type { VoiceWavClip } from "./voiceWavEncoder";

const RATE = 24_000;

/** Speech-like bursts of 2–9 s, each followed by a pause of 0.4–0.9 s; quiet spans returned. */
function syntheticDictation(seconds: number) {
  const pcm = new Int16Array(seconds * RATE);
  const pauses: Array<[number, number]> = [];
  let seed = 7;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  let at = 0;
  while (at < pcm.length) {
    const speech = Math.floor((2 + 7 * random()) * RATE);
    for (let index = at; index < Math.min(pcm.length, at + speech); index += 1)
      pcm[index] = Math.round(8_000 * Math.sin(index / 7) * (0.6 + 0.4 * random()));
    at += speech;
    const pause = Math.floor((0.4 + 0.5 * random()) * RATE);
    pauses.push([at, Math.min(pcm.length, at + pause)]);
    // Room noise, never true silence.
    for (let index = at; index < Math.min(pcm.length, at + pause); index += 1)
      pcm[index] = Math.round(60 * (random() - 0.5));
    at += pause;
  }
  return { clip: clipOf(pcm), pcm, pauses };
}

function clipOf(pcm: Int16Array): VoiceWavClip {
  const wavBytes = new Uint8Array(44 + pcm.length * 2);
  const view = new DataView(wavBytes.buffer);
  for (let index = 0; index < pcm.length; index += 1)
    view.setInt16(44 + index * 2, pcm[index]!, true);
  return {
    wavBytes,
    base64: Base64.encode(wavBytes),
    sampleRateHz: RATE,
    durationMs: Math.round((pcm.length / RATE) * 1000),
  };
}

function samplesOf(clip: VoiceWavClip) {
  const view = new DataView(clip.wavBytes.buffer, clip.wavBytes.byteOffset);
  expect(view.getUint32(24, true)).toBe(RATE);
  expect(view.getUint32(40, true)).toBe(clip.wavBytes.byteLength - 44);
  const pcm = new Int16Array((clip.wavBytes.byteLength - 44) / 2);
  for (let index = 0; index < pcm.length; index += 1)
    pcm[index] = view.getInt16(44 + index * 2, true);
  return pcm;
}

afterEach(() => resetVoiceProcessingForTests());

it("sends a recording of up to two minutes whole", () => {
  const { clip } = syntheticDictation(DICTATION_PIECE_MAX_SECONDS);
  expect(splitDictationClip(clip)).toEqual([clip]);
});

it("cuts a 10-minute recording at pauses into pieces each request can carry", () => {
  const { clip, pcm, pauses } = syntheticDictation(600);
  const pieces = splitDictationClip(clip);
  expect(pieces.length).toBeGreaterThanOrEqual(5);
  let at = 0;
  for (const [index, piece] of pieces.entries()) {
    const samples = samplesOf(piece);
    expect(samples.length).toBeLessThanOrEqual(DICTATION_PIECE_MAX_SECONDS * RATE);
    expect(piece.base64.length).toBeLessThan(VOICE_AUDIO_BASE64_MAX_CHARS);
    // Nothing is lost or repeated: the pieces are the recording, in order.
    expect(samples).toEqual(pcm.subarray(at, at + samples.length));
    at += samples.length;
    // Every cut falls inside a pause, never in a word.
    if (index < pieces.length - 1)
      expect(pauses.some(([start, end]) => at > start && at < end)).toBe(true);
  }
  expect(at).toBe(pcm.length);
});

it("joins pieces once, dropping words both sides of a cut heard", () => {
  expect(joinDictationPieces(["We measured the", "the sample twice."])).toBe(
    "We measured the the sample twice.",
  );
  expect(
    joinDictationPieces(["Then we measured the sample", "measured the sample, twice.", ""]),
  ).toBe("Then we measured the sample, twice.");
  expect(joinDictationPieces(["שלום לכולם היום", "לכולם היום נדבר על"])).toBe(
    "שלום לכולם היום נדבר על",
  );
});

it("transcribes a 10-minute dictation piece by piece and delivers one text", async () => {
  const { clip } = syntheticDictation(600);
  const seen: number[] = [];
  const transcribe = vi.fn<VoiceJobInput["voiceBridge"]["transcribe"]>(async (request) => {
    seen.push(request.durationMs);
    return { text: `piece ${seen.length}` };
  });
  const deliver = vi.fn();
  await startVoiceJob({
    ownerKey: "long",
    clip: Promise.resolve(clip),
    send: false,
    voiceBridge: { transcribe },
    engineClass: "chatgpt",
    correction: null,
    language: undefined,
    recordAnalytics: () => {},
    messages: ((message: string) => message) as VoiceJobInput["messages"],
    deliver,
    fail: vi.fn(),
  }).done;
  expect(seen.length).toBeGreaterThanOrEqual(5);
  expect(seen.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(599_990);
  expect(new Set(transcribe.mock.calls.map(([request]) => request.requestId)).size).toBe(
    seen.length,
  );
  expect(deliver).toHaveBeenCalledWith(
    seen.map((_, index) => `piece ${index + 1}`).join(" "),
    false,
  );
});

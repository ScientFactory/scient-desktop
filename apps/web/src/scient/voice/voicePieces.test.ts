import { VOICE_AUDIO_BASE64_MAX_CHARS } from "@t3tools/contracts/voice";
import { describe, expect, it } from "vite-plus/test";

import {
  EmptyVoicePieceError,
  VOICE_PIECE_MAX_SECONDS,
  VoicePieceCutter,
  VoicePieces,
  encodeVoicePiece,
  joinVoicePieces,
  type CutVoicePiece,
} from "./voicePieces";
import type { VoiceWavClip } from "./voiceWavEncoder";

// Low, so that long recordings stay small; the cutter works in seconds.
const RATE = 1_000;

/** Speech is a loud tone; a pause is silence. Durations in seconds. */
function recording(...parts: readonly (readonly ["speech" | "pause", number])[]): Float32Array {
  const samples = new Float32Array(
    parts.reduce((sum, [, seconds]) => sum + Math.round(seconds * RATE), 0),
  );
  let offset = 0;
  for (const [kind, seconds] of parts) {
    const length = Math.round(seconds * RATE);
    if (kind === "speech")
      for (let index = 0; index < length; index += 1)
        samples[offset + index] = 0.2 * Math.sin((2 * Math.PI * 110 * index) / RATE + 0.5);
    offset += length;
  }
  return samples;
}

function cut(samples: Float32Array, sizes: () => number = () => samples.length): CutVoicePiece[] {
  const pieces: CutVoicePiece[] = [];
  const cutter = new VoicePieceCutter(RATE, (piece) => pieces.push(piece));
  for (let offset = 0; offset < samples.length;) {
    const size = sizes();
    cutter.push(samples.subarray(offset, offset + size));
    offset += size;
  }
  const last = cutter.finish();
  return last ? [...pieces, last] : pieces;
}

function expectNothingLost(pieces: readonly CutVoicePiece[], samples: Float32Array): void {
  let end = 0;
  const joined = new Float32Array(samples.length);
  for (const piece of pieces) {
    expect(piece.start).toBe(end);
    expect(piece.samples.length).toBe(piece.end - piece.start);
    joined.set(piece.samples, piece.start);
    end = piece.end;
  }
  expect(end).toBe(samples.length);
  expect(joined).toEqual(samples);
}

describe("cutting a long recording", () => {
  it.each([
    [
      "early pause",
      [
        ["speech", 60],
        ["pause", 2],
        ["speech", 50],
      ],
      [],
    ],
    ["shorter than the limit", [["speech", 170]], []],
    [
      "first late pause",
      [
        ["speech", 90],
        ["pause", 1],
        ["speech", 40],
        ["pause", 1],
        ["speech", 60],
      ],
      [131_500],
    ],
    [
      "quietest moment before the limit",
      [
        ["speech", 168],
        ["pause", 0.02],
        ["speech", 100],
      ],
      [168_020],
    ],
    [
      "ending too short for a separate request",
      [
        ["speech", 125],
        ["pause", 0.5],
        ["speech", 0.3],
      ],
      [],
    ],
  ] as const)(
    "cuts at the expected boundaries without losing samples: %s",
    (_name, parts, cuts) => {
      const samples = recording(...parts);
      const pieces = cut(samples);
      expect(pieces.map((piece) => piece.end)).toEqual([...cuts, samples.length]);
      expectNothingLost(pieces, samples);
    },
  );

  it("keeps every sample of an hour, whatever size the audio arrives in", () => {
    const samples = recording(
      ...Array.from(
        { length: 240 },
        () =>
          [
            ["speech", 14.3],
            ["pause", 0.7],
          ] as const,
      ).flat(),
    );
    const whole = cut(samples);
    let size = 37;
    const streamed = cut(samples, () => (size = ((size * 7) % 4099) + 1));
    expect(streamed.map(({ end }) => end)).toEqual(whole.map(({ end }) => end));
    expectNothingLost(streamed, samples);
    for (const piece of whole)
      expect(piece.samples.length / RATE).toBeLessThanOrEqual(VOICE_PIECE_MAX_SECONDS);
  });

  it("keeps the longest piece within one request", () => {
    const samples = new Float32Array(24_000 * VOICE_PIECE_MAX_SECONDS);
    const clip = encodeVoicePiece(
      { start: 0, end: samples.length, samples, spoken: true, silent: false, voiced: 0 },
      24_000,
    );
    expect(clip!.base64.length).toBeLessThan(VOICE_AUDIO_BASE64_MAX_CHARS);
  });

  it("tells speech from steady microphone noise", () => {
    const noise = Float32Array.from(
      { length: 10 * RATE },
      (_, index) => 0.02 * Math.sin(index * 12.9898) * Math.SQRT2,
    );
    expect(cut(noise)[0]).toMatchObject({ spoken: false, silent: false });
    const speech = recording(["speech", 3]);
    for (const [index, sample] of speech.entries()) noise[2 * RATE + index]! += sample;
    expect(cut(noise)[0]).toMatchObject({ spoken: true });
    expect(cut(new Float32Array(RATE))[0]).toMatchObject({ spoken: false, silent: true });
  });
});

const live = () => new AbortController().signal;

/** Pieces told apart by their length: the first is 100 ms long, the next 200 ms … */
function piecesOf(count: number, kind: Partial<CutVoicePiece> = { spoken: true }): VoicePieces {
  const pieces = new VoicePieces();
  for (let index = 1; index <= count; index += 1) {
    const samples = new Float32Array(index * 100).fill(0.1);
    pieces.add(
      { start: 0, end: samples.length, samples, spoken: true, silent: false, voiced: 0, ...kind },
      RATE,
    );
  }
  return pieces;
}

function engine(answers: Record<number, () => string> = {}, concurrency = 1) {
  const requests: number[] = [];
  return {
    requests,
    concurrency,
    transcribe: async (clip: VoiceWavClip) => {
      const index = clip.durationMs / 100;
      requests.push(index);
      return answers[index]?.() ?? `p${index}`;
    },
  };
}
const fail = (message: string) => () => {
  throw new Error(message);
};

describe("transcribing pieces", () => {
  it("joins them in the order they were spoken, however they finish", async () => {
    const second = Promise.withResolvers<void>();
    const finished: number[] = [];
    const text = await piecesOf(3).transcribe(
      {
        concurrency: 3,
        transcribe: async ({ durationMs }) => {
          if (durationMs === 100) await second.promise;
          finished.push(durationMs);
          if (durationMs === 200) second.resolve();
          return `p${durationMs / 100}`;
        },
      },
      live(),
    );
    expect(finished[0]).not.toBe(100);
    expect(text).toBe("p1 p2 p3");
  });

  it("keeps what was heard after a failure and retries only what is missing", async () => {
    const pieces = piecesOf(4);
    const failing = engine({ 2: fail("engine failed") });
    await expect(pieces.transcribe(failing, live())).rejects.toThrow("engine failed");
    expect(failing.requests).toEqual([1, 2]);
    expect(pieces.heard).toBe("p1");
    expect(pieces.canRetry).toBe(true);

    const working = engine();
    await expect(pieces.transcribe(working, live())).resolves.toBe("p1 p2 p3 p4");
    expect(working.requests).toEqual([2, 3, 4]);
    expect(pieces.retainedBytes).toBe(0);
    expect(pieces.canRetry).toBe(false);
  });

  it.each([
    [1, [2, 3]],
    [3, [2]],
  ] as const)(
    "recovers only the prefix and retries missing pieces with %i workers",
    async (concurrency, requests) => {
      const pieces = piecesOf(3);
      const failing = engine({ 2: fail("offline") }, concurrency);
      await expect(pieces.transcribe(failing, live())).rejects.toThrow("offline");
      expect(pieces.takeHeard()).toBe("p1");
      expect(pieces.heard).toBe("");
      const retry = engine();
      await expect(pieces.transcribe(retry, live())).resolves.toBe("p2 p3");
      expect(retry.requests).toEqual(requests);
    },
  );

  it("treats an empty transcript for speech as a failure, and for noise as nothing said", async () => {
    await expect(piecesOf(3).transcribe(engine({ 2: () => " " }), live())).rejects.toBeInstanceOf(
      EmptyVoicePieceError,
    );
    await expect(
      piecesOf(3, { spoken: false }).transcribe(engine({ 2: () => "" }), live()),
    ).resolves.toBe("p1 p3");
  });

  it("sends no request for complete silence beside speech", async () => {
    const pieces = piecesOf(1);
    pieces.add(
      {
        start: 0,
        end: 200,
        samples: new Float32Array(200),
        spoken: false,
        silent: true,
        voiced: 0,
      },
      RATE,
    );
    const only = engine();
    await expect(pieces.transcribe(only, live())).resolves.toBe("p1");
    expect(only.requests).toEqual([1]);
  });

  it("keeps a short recording that came back empty, for another engine", async () => {
    const pieces = piecesOf(1);
    await expect(pieces.transcribe(engine({ 1: () => "" }), live())).resolves.toBe("");
    expect(pieces.canRetry).toBe(true);
    await expect(pieces.transcribe(engine(), live())).resolves.toBe("p1");
    expect(piecesOf(1, { spoken: false }).canRetry).toBe(false);
  });

  it("starts nothing more once cancelled", async () => {
    const controller = new AbortController();
    const cancelling = engine({
      1: () => {
        controller.abort();
        return "p1";
      },
    });
    await expect(piecesOf(3).transcribe(cancelling, controller.signal)).rejects.toThrow();
    expect(cancelling.requests).toEqual([1]);
  });
});

describe("hearing a recording as one", () => {
  it("sends neighbouring pieces together up to the engine's limit", async () => {
    const separate = engine();
    const runs: number[] = [];
    const text = await piecesOf(4).transcribe(
      {
        ...separate,
        whole: {
          maxMs: 600,
          transcribe: async (audio) => {
            runs.push(audio.length);
            return "one two three";
          },
        },
      },
      live(),
    );
    expect(runs).toEqual([3]);
    expect(separate.requests).toEqual([4]);
    expect(text).toBe("one two three p4");
  });

  it.each([
    ["fails", fail("connection closed")],
    ["hears nothing", () => ""],
  ])("falls back to separate pieces when it %s", async (_, answer) => {
    const separate = engine();
    const text = await piecesOf(3).transcribe(
      { ...separate, whole: { maxMs: 10_000, transcribe: async () => answer() } },
      live(),
    );
    expect(text).toBe("p1 p2 p3");
    expect(separate.requests).toEqual([1, 2, 3]);
  });
});

it("joins every word where pieces meet, since no audio is sent twice", () => {
  expect(joinVoicePieces(["the patient is not", "patient is stable"])).toBe(
    "the patient is not patient is stable",
  );
  expect(joinVoicePieces(["שלום לכולם", "  ", "היום נדבר"])).toBe("שלום לכולם היום נדבר");
});

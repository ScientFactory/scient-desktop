import { VOICE_AUDIO_BASE64_MAX_CHARS } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  cutDictationPieces,
  DICTATION_PIECE_OVERLAP_SECONDS,
  DictationPieceCutter,
  DictationPieceStream,
  joinDictationPieces,
} from "./dictationPieces";
import { encodeWavClip } from "./voiceWavEncoder";

const RATE = 16_000;

/** Speech is a loud tone; a pause is silence. Durations in seconds. */
function recording(parts: readonly (readonly ["speech" | "pause", number])[]): Float32Array {
  const total = parts.reduce((sum, [, seconds]) => sum + Math.round(seconds * RATE), 0);
  const samples = new Float32Array(total);
  let offset = 0;
  for (const [kind, seconds] of parts) {
    const length = Math.round(seconds * RATE);
    if (kind === "speech") {
      for (let index = 0; index < length; index += 1) {
        samples[offset + index] = 0.2 * Math.sin((2 * Math.PI * 220 * index) / RATE);
      }
    }
    offset += length;
  }
  return samples;
}

describe("cutDictationPieces", () => {
  it("cuts a 10-minute dictation at pauses into pieces that each fit one request", () => {
    // 12 s of speech, then a 1 s pause, for ten minutes.
    const parts: ["speech" | "pause", number][] = [];
    for (let elapsed = 0; elapsed < 600; elapsed += 13) parts.push(["speech", 12], ["pause", 1]);
    const samples = recording(parts);
    expect(samples.length / RATE).toBeGreaterThanOrEqual(600);

    const pieces = cutDictationPieces(samples, RATE);

    expect(pieces.length).toBeGreaterThanOrEqual(40);
    expect(pieces.every((piece) => !piece.overlaps)).toBe(true);
    // Only the half second of silence after the last pause has no speech.
    expect(pieces.filter((piece) => !piece.speech)).toHaveLength(1);
    // Every piece starts where the previous ended: no audio is lost between them.
    for (const [index, piece] of pieces.entries()) {
      if (index > 0) expect(piece.start).toBe(pieces[index - 1]!.end);
    }
    expect(pieces[0]!.start).toBe(0);
    expect(pieces.at(-1)!.end).toBe(samples.length);
    const longest = pieces.reduce((max, piece) =>
      piece.end - piece.start > max.end - max.start ? piece : max,
    );
    const encoded = encodeWavClip([samples.subarray(longest.start, longest.end)], RATE);
    expect(encoded.base64.length).toBeLessThan(VOICE_AUDIO_BASE64_MAX_CHARS);
  });

  it("forces a cut at 30 s of unbroken speech and repeats a second across it", () => {
    const samples = recording([["speech", 95]]);

    const pieces = cutDictationPieces(samples, RATE);

    expect(pieces.map((piece) => piece.overlaps)).toEqual([false, true, true, true]);
    expect(pieces[1]!.start).toBe(30 * RATE - DICTATION_PIECE_OVERLAP_SECONDS * RATE);
    for (const piece of pieces) expect(piece.samples.length / RATE).toBeLessThanOrEqual(30);
    expect(pieces.at(-1)!.end).toBe(samples.length);
  });

  it("marks a quiet recording as having no speech instead of dropping it", () => {
    const samples = new Float32Array(RATE * 4).fill(0.004);

    expect(cutDictationPieces(samples, RATE)).toEqual([
      expect.objectContaining({ start: 0, end: samples.length, overlaps: false, speech: false }),
    ]);
  });

  it("cuts the same pieces whatever size the audio arrives in", () => {
    const samples = recording([
      ["speech", 14],
      ["pause", 0.7],
      ["speech", 31],
      ["pause", 40],
      ["speech", 0.3],
    ]);
    const whole = cutDictationPieces(samples, RATE);
    const streamed: { start: number; end: number; samples: Float32Array }[] = [];
    const cutter = new DictationPieceCutter(RATE, (piece) => streamed.push(piece));
    // Awkward sizes: frames and seconds never line up with them.
    for (
      let offset = 0, size = 37;
      offset < samples.length;
      offset += size, size = ((size * 7) % 4099) + 1
    )
      cutter.push(samples.subarray(offset, Math.min(samples.length, offset + size)));
    cutter.finish();

    expect(streamed.map(({ start, end }) => [start, end])).toEqual(
      whole.map(({ start, end }) => [start, end]),
    );
    for (const [index, piece] of streamed.entries())
      expect(piece.samples).toEqual(whole[index]!.samples);
  });

  it("marks a stretch of silence between spoken parts as having no speech", () => {
    const samples = recording([
      ["speech", 11],
      ["pause", 40],
      ["speech", 3],
    ]);

    const pieces = cutDictationPieces(samples, RATE);
    const heard = pieces
      .filter((piece) => piece.speech)
      .reduce((sum, piece) => sum + piece.end - piece.start, 0);

    expect(heard / RATE).toBeLessThan(30);
    expect(pieces.at(-1)!.end).toBe(samples.length);
  });
});

describe("joinDictationPieces", () => {
  it("drops the words an overlapping piece heard twice", () => {
    expect(
      joinDictationPieces([
        { text: "We measured the quick brown fox", overlaps: false },
        { text: "brown fox. Then it jumped", overlaps: true },
      ]),
    ).toBe("We measured the quick brown fox. Then it jumped");
  });

  it("replaces a word the cut split with its whole form", () => {
    expect(
      joinDictationPieces([
        { text: "we measured the samp", overlaps: false },
        { text: "measured the sample size twice", overlaps: true },
      ]),
    ).toBe("we measured the sample size twice");
  });

  it("keeps repeated words across a pause, where nothing was heard twice", () => {
    expect(
      joinDictationPieces([
        { text: "yes", overlaps: false },
        { text: "yes", overlaps: false },
      ]),
    ).toBe("yes yes");
  });

  it("joins Hebrew pieces and skips empty ones", () => {
    expect(
      joinDictationPieces([
        { text: "שלום לכולם", overlaps: false },
        { text: "  ", overlaps: false },
        { text: "לכולם היום נדבר", overlaps: true },
      ]),
    ).toBe("שלום לכולם היום נדבר");
  });
});

/** Pieces of different lengths: speech of 10 s, 11 s, 12 s … each ending at a 1 s pause. */
function growingPieces(count: number): Float32Array {
  const parts: ["speech" | "pause", number][] = [];
  for (let index = 0; index < count; index += 1) parts.push(["speech", 10 + index], ["pause", 1]);
  return recording(parts);
}

/** Which of `growingPieces` this is: the first is 10.5 s, the next 12 s, 13 s … */
function pieceIndex(samples: Float32Array): number {
  const seconds = samples.length / RATE;
  return seconds === 10.5 ? 0 : seconds - 11;
}

describe("DictationPieceStream", () => {
  it("keeps the recording's order while pieces finish out of order", async () => {
    // Each even piece finishes only after the odd piece behind it, so later pieces land first.
    const finished = Array.from({ length: 8 }, () => Promise.withResolvers<void>());
    const finishOrder: number[] = [];
    const signal = new AbortController().signal;
    const stream = new DictationPieceStream(
      RATE,
      async (samples) => {
        const index = pieceIndex(samples);
        if (index % 2 === 0 && index + 1 < 7) await finished[index + 1]!.promise;
        finishOrder.push(index);
        finished[index]!.resolve();
        return `p${index}`;
      },
      signal,
    );
    stream.feed(growingPieces(7));

    const text = await stream.finish(signal);

    expect(finishOrder.slice(0, 2)).toEqual([1, 0]);
    expect(text).toBe("p0 p1 p2 p3 p4 p5 p6");
  });

  it("tries a piece that failed while recording again when the recording ends", async () => {
    const signal = new AbortController().signal;
    let failures = 1;
    let calls = 0;
    const stream = new DictationPieceStream(
      RATE,
      async (samples) => {
        calls += 1;
        if (pieceIndex(samples) === 0 && failures > 0) {
          failures -= 1;
          throw new Error("network dropped");
        }
        return `p${pieceIndex(samples)}`;
      },
      signal,
      { retryDelaysMs: [0] },
    );
    stream.feed(growingPieces(3));

    await expect(stream.finish(signal)).resolves.toBe("p0 p1 p2");
    expect(calls).toBe(4);
  });

  it("fails once a piece keeps failing, and stops the others", async () => {
    const signal = new AbortController().signal;
    const aborted = vi.fn();
    const stream = new DictationPieceStream(
      RATE,
      (samples, pieceSignal) => {
        if (pieceIndex(samples) === 0) return Promise.reject(new Error("engine failed"));
        return new Promise((_, reject) =>
          pieceSignal.addEventListener("abort", () => {
            aborted();
            reject(pieceSignal.reason);
          }),
        );
      },
      signal,
      { retryDelaysMs: [] },
    );
    stream.feed(growingPieces(5));

    await expect(stream.finish(signal)).rejects.toThrow("engine failed");
    expect(aborted).toHaveBeenCalledTimes(2);
  });

  it("sends a recording with no speech whole, and skips silence once there is speech", async () => {
    const signal = new AbortController().signal;
    const sent: number[] = [];
    const transcribe = async (samples: Float32Array) => {
      sent.push(samples.length / RATE);
      return "words";
    };
    const quiet = new DictationPieceStream(RATE, transcribe, signal);
    quiet.feed(new Float32Array(RATE * 65).fill(0.004));
    await expect(quiet.finish(signal)).resolves.toBe("words");
    expect(sent.reduce((sum, seconds) => sum + seconds, 0)).toBeGreaterThanOrEqual(65);

    sent.length = 0;
    const spoken = new DictationPieceStream(RATE, transcribe, signal);
    spoken.feed(
      recording([
        ["pause", 45],
        ["speech", 5],
        ["pause", 45],
      ]),
    );
    await spoken.finish(signal);
    expect(sent.reduce((sum, seconds) => sum + seconds, 0)).toBeLessThan(45);
  });

  it("holds at most a few pieces of audio in memory however long the dictation runs", async () => {
    const signal = new AbortController().signal;
    const called = Array.from({ length: 300 }, () => Promise.withResolvers<void>());
    let pieces = 0;
    let peak = 0;
    const stream: DictationPieceStream = new DictationPieceStream(
      RATE,
      async () => {
        peak = Math.max(peak, stream.retainedSamples);
        called[pieces]!.resolve();
        pieces += 1;
        return `p${pieces}`;
      },
      signal,
    );
    // An hour of speech with a pause every 13 s, as the microphone delivers it.
    const pattern = recording([
      ["speech", 12],
      ["pause", 1],
    ]);
    const patterns = Math.ceil(3_600 / 13);
    for (let index = 0; index < patterns; index += 1) {
      for (let offset = 0; offset < pattern.length; offset += 2_048) {
        stream.feed(pattern.subarray(offset, offset + 2_048));
        peak = Math.max(peak, stream.retainedSamples);
      }
      // Each piece goes out while the next is still being recorded.
      await called[index]!.promise;
    }

    const text = await stream.finish(signal);

    expect(pieces).toBe(patterns);
    expect(text.split(" ")).toHaveLength(patterns);
    // The piece being cut, the one kept back for a short ending, and three being sent.
    expect(peak / RATE).toBeLessThanOrEqual(5 * 30);
  });
});

describe("review regressions: no speech is lost at piece edges", () => {
  it("keeps the last 0.4 s of 30.4 s of unbroken speech", () => {
    const samples = recording([["speech", 30.4]]);

    const pieces = cutDictationPieces(samples, RATE);

    expect(pieces.at(-1)!.end).toBe(samples.length);
  });

  it("keeps a short spoken ending after a pause", () => {
    const samples = recording([
      ["speech", 9.5],
      ["pause", 0.5],
      ["speech", 0.4],
    ]);

    const pieces = cutDictationPieces(samples, RATE);

    expect(pieces.at(-1)!.end).toBe(samples.length);
  });

  it("keeps a forced piece within 30 s, its repeated second included", () => {
    const pieces = cutDictationPieces(recording([["speech", 95]]), RATE);

    for (const piece of pieces) expect((piece.end - piece.start) / RATE).toBeLessThanOrEqual(30);
  });

  it("keeps an edge word that is not a piece of a repeated word", () => {
    expect(
      joinDictationPieces([
        { text: "the patient is not", overlaps: false },
        { text: "patient is stable", overlaps: true },
      ]),
    ).toBe("the patient is not patient is stable");
  });
});

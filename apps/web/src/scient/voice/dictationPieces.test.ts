import { VOICE_AUDIO_BASE64_MAX_CHARS } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  cutDictationPieces,
  DICTATION_PIECE_OVERLAP_SECONDS,
  joinDictationPieces,
  transcribeDictationPieces,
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
    // Every piece starts where the previous ended: no audio is lost between them.
    for (const [index, piece] of pieces.entries()) {
      if (index > 0) expect(piece.start).toBe(pieces[index - 1]!.end);
    }
    expect(pieces[0]!.start).toBe(0);
    expect(pieces.at(-1)!.end).toBeGreaterThan(samples.length - RATE * 2);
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
    for (const piece of pieces) {
      expect((piece.end - piece.start) / RATE).toBeLessThanOrEqual(
        30 + DICTATION_PIECE_OVERLAP_SECONDS,
      );
    }
    expect(pieces.at(-1)!.end).toBe(samples.length);
  });

  it("sends a quiet recording whole instead of dropping it", () => {
    const samples = new Float32Array(RATE * 4).fill(0.004);

    expect(cutDictationPieces(samples, RATE)).toEqual([
      { start: 0, end: samples.length, overlaps: false },
    ]);
  });

  it("skips a stretch of silence between spoken parts", () => {
    const samples = recording([
      ["speech", 11],
      ["pause", 40],
      ["speech", 3],
    ]);

    const pieces = cutDictationPieces(samples, RATE);
    const heard = pieces.reduce((sum, piece) => sum + piece.end - piece.start, 0) / RATE;

    expect(heard).toBeLessThan(25);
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

describe("transcribeDictationPieces", () => {
  const pieces = Array.from({ length: 7 }, (_, index) => ({
    start: index * RATE,
    end: (index + 1) * RATE,
    overlaps: false,
  }));

  it("keeps the recording's order while pieces finish out of order", async () => {
    // Each even piece finishes only after the odd piece behind it, so later pieces land first.
    const finishedPieces = Array.from({ length: pieces.length + 1 }, () =>
      Promise.withResolvers<void>(),
    );
    const finishOrder: number[] = [];
    const text = await transcribeDictationPieces(
      pieces,
      async (piece) => {
        const index = piece.start / RATE;
        if (index % 2 === 0 && index + 1 < pieces.length) await finishedPieces[index + 1]!.promise;
        finishOrder.push(index);
        finishedPieces[index]!.resolve();
        return `p${index}`;
      },
      new AbortController().signal,
    );

    expect(finishOrder.slice(0, 2)).toEqual([1, 0]);
    expect(text).toBe("p0 p1 p2 p3 p4 p5 p6");
  });

  it("stops the other pieces once one fails", async () => {
    const started = vi.fn();
    const aborted = vi.fn();
    const result = transcribeDictationPieces(
      pieces,
      (piece, signal) => {
        started(piece.start / RATE);
        if (piece.start === RATE) return Promise.reject(new Error("engine failed"));
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => {
            aborted();
            reject(signal.reason);
          }),
        );
      },
      new AbortController().signal,
    );

    await expect(result).rejects.toThrow("engine failed");
    expect(started).toHaveBeenCalledTimes(3);
    expect(aborted).toHaveBeenCalledTimes(2);
  });
});

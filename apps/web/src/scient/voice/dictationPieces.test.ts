import { VOICE_AUDIO_BASE64_MAX_CHARS } from "@t3tools/contracts/voice";
import { describe, expect, it } from "vite-plus/test";

import {
  cutDictationPieces,
  type DictationPiece,
  DictationPieceCutter,
  DictationPieceStream,
  joinDictationPieces,
  LastingDictationError,
  NoiseFloor,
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

/** Steady microphone noise with this loudness, the same on every run. */
function noise(seconds: number, level: number): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE));
  let seed = 1;
  for (let index = 0; index < samples.length; index += 1) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    samples[index] = (seed / 1_073_741_824 - 1) * level * Math.sqrt(3);
  }
  return samples;
}

/**
 * 30.04 s at one level, quiet only at its start, at one frame near the limit and at 30 s. The cut
 * lands mid-frame at 28.45 s, so the 1.59 s ending is analysed again in frames 10 ms off the
 * recording's; the noise floor must still hear each 20 ms of the recording once.
 */
function gridShiftingRecording(): Float32Array {
  const FRAME = 0.02 * RATE;
  const audio = new Float32Array(Math.round(30.04 * RATE)).fill(0.1);
  audio.fill(0.02, 0, 29 * FRAME);
  audio.fill(0.015, 1422 * FRAME, 1423 * FRAME);
  audio.fill(0.02, 1500 * FRAME, 1501 * FRAME);
  return audio;
}

/** Remembers every frame level the cutter gives its noise floor. */
class HeardNoise extends NoiseFloor {
  readonly levels: number[] = [];
  override add(level: number): void {
    this.levels.push(level);
    super.add(level);
  }
}

/** Every piece starts where the one before ended, fits one request, and the last ends the audio. */
function expectContiguous(pieces: readonly DictationPiece[], length: number): void {
  expect(pieces[0]!.start).toBe(0);
  for (const [index, piece] of pieces.entries()) {
    if (index > 0) expect(piece.start).toBe(pieces[index - 1]!.end);
    expect(piece.samples.length / RATE).toBeLessThanOrEqual(30);
  }
  expect(pieces.at(-1)!.end).toBe(length);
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
    // Only the half second of silence after the last pause has no speech.
    expect(pieces.filter((piece) => !piece.speech)).toHaveLength(1);
    expectContiguous(pieces, samples.length);
    const longest = pieces.reduce((max, piece) =>
      piece.end - piece.start > max.end - max.start ? piece : max,
    );
    const encoded = encodeWavClip([samples.subarray(longest.start, longest.end)], RATE);
    expect(encoded.base64.length).toBeLessThan(VOICE_AUDIO_BASE64_MAX_CHARS);
  });

  it("cuts unbroken speech at its quietest moment before 30 s, repeating nothing", () => {
    // A 20 ms dip at 27.3 s is the quietest moment in the last five seconds before the limit.
    const samples = recording([
      ["speech", 27.3],
      ["pause", 0.02],
      ["speech", 12.68],
    ]);

    const pieces = cutDictationPieces(samples, RATE);

    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.end).toBe(Math.round(27.31 * RATE));
    expectContiguous(pieces, samples.length);
  });

  it("marks a quiet recording as having no speech instead of dropping it", () => {
    const samples = new Float32Array(RATE * 4).fill(0.004);

    expect(cutDictationPieces(samples, RATE)).toEqual([
      expect.objectContaining({ start: 0, end: samples.length, speech: false, spoken: false }),
    ]);
  });

  it("cuts the same pieces whatever size the audio arrives in", () => {
    const samples = recording([
      ["speech", 14],
      ["pause", 0.7],
      ["speech", 31],
      ["pause", 40],
      ["speech", 27.3],
      ["pause", 0.02],
      ["speech", 40],
      ["pause", 1],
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

describe("piece boundaries keep every word", () => {
  it.each([30.4, 60.4, 95])("keeps the end of %d s of unbroken speech", (seconds) => {
    const samples = recording([["speech", seconds]]);

    expectContiguous(cutDictationPieces(samples, RATE), samples.length);
  });

  it("keeps a short spoken ending after a pause", () => {
    const samples = recording([
      ["speech", 9.5],
      ["pause", 0.5],
      ["speech", 0.4],
    ]);

    const pieces = cutDictationPieces(samples, RATE);

    expect(pieces.at(-1)!.end).toBe(samples.length);
    expect(pieces.some((piece) => piece.end === samples.length && piece.speech)).toBe(true);
  });

  it("cuts inside a pause that reaches the 30 s limit", () => {
    const samples = recording([
      ["speech", 29.7],
      ["pause", 1],
      ["speech", 5],
    ]);

    const pieces = cutDictationPieces(samples, RATE);

    expect(pieces[0]!.end / RATE).toBeGreaterThan(29.7);
    expect(pieces[0]!.end / RATE).toBeLessThanOrEqual(30);
    expectContiguous(pieces, samples.length);
  });
});

describe("joinDictationPieces", () => {
  it("keeps every word where pieces meet, since no audio is sent twice", () => {
    expect(joinDictationPieces(["the patient is not", "patient is stable"])).toBe(
      "the patient is not patient is stable",
    );
    expect(joinDictationPieces(["the patient is not", "patient is noticeably better"])).toBe(
      "the patient is not patient is noticeably better",
    );
    expect(joinDictationPieces(["we tested the sam", "sample twice"])).toBe(
      "we tested the sam sample twice",
    );
    expect(joinDictationPieces(["yes", "yes"])).toBe("yes yes");
  });

  it("joins Hebrew pieces and skips empty ones", () => {
    expect(joinDictationPieces(["שלום לכולם", "  ", "היום נדבר"])).toBe("שלום לכולם היום נדבר");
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

/** An engine that answers `p<index>`, or fails pieces listed in `failing` until they are removed. */
function engine(failing: Map<number, () => Error | string>) {
  const requests: number[] = [];
  const transcribe = async (samples: Float32Array) => {
    const index = pieceIndex(samples);
    requests.push(index);
    const failure = failing.get(index)?.();
    if (failure instanceof Error) throw failure;
    return failure ?? `p${index}`;
  };
  return { requests, transcribe };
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

  it("tries a piece that failed while recording again, after a pause", async () => {
    const signal = new AbortController().signal;
    let failures = 1;
    const { requests, transcribe } = engine(
      new Map([[0, () => (failures-- > 0 ? new Error("network dropped") : "p0")]]),
    );
    const stream = new DictationPieceStream(RATE, transcribe, signal, { retryDelaysMs: [0] });
    stream.feed(growingPieces(3));

    await expect(stream.finish(signal)).resolves.toBe("p0 p1 p2");
    expect(requests).toHaveLength(4);
  });

  it("sends a recording with no speech whole, and skips silence once there is speech", async () => {
    const signal = new AbortController().signal;
    const sent: number[] = [];
    const transcribe = async (samples: Float32Array) => {
      sent.push(samples.length / RATE);
      return "";
    };
    const quiet = new DictationPieceStream(RATE, transcribe, signal);
    quiet.feed(new Float32Array(RATE * 65).fill(0.004));
    // Nothing was said, so an empty transcript is an answer, not a failure.
    await expect(quiet.finish(signal)).resolves.toBe("");
    expect(sent.reduce((sum, seconds) => sum + seconds, 0)).toBeGreaterThanOrEqual(65);

    sent.length = 0;
    const spoken = new DictationPieceStream(
      RATE,
      async (samples) => {
        sent.push(samples.length / RATE);
        return "words";
      },
      signal,
    );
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
    let peakBytes = 0;
    const stream: DictationPieceStream = new DictationPieceStream(
      RATE,
      async () => {
        peak = Math.max(peak, stream.retainedSamples);
        peakBytes = Math.max(peakBytes, stream.retainedBytes);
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
        peakBytes = Math.max(peakBytes, stream.retainedBytes);
      }
      // Each piece goes out while the next is still being recorded.
      await called[index]!.promise;
    }

    const text = await stream.finish(signal);

    expect(pieces).toBe(patterns);
    expect(text.split(" ")).toHaveLength(patterns);
    // The piece being cut, the one kept back for a short ending, and three being sent.
    expect(peak / RATE).toBeLessThanOrEqual(5 * 30);
    // Waiting pieces are Blobs: a few at a time, and none once every piece has its text.
    expect(peakBytes / (RATE * 4)).toBeLessThanOrEqual(5 * 30);
    expect(stream.retainedBytes).toBe(0);
  });

  it("keeps the pieces after an early failure for Retry, and holds no audio once released", async () => {
    const signal = new AbortController().signal;
    const stream = new DictationPieceStream(
      RATE,
      async () => {
        throw new LastingDictationError({ message: "Sign in to dictate." });
      },
      signal,
    );
    // Ten minutes after the first piece failed for good: nothing more is sent, all of it waits.
    const pattern = recording([
      ["speech", 12],
      ["pause", 1],
    ]);
    for (let index = 0; index < 46; index += 1) stream.feed(pattern);
    await expect(stream.finish(signal)).rejects.toThrow("Sign in to dictate.");
    expect(stream.retainedBytes / (RATE * 4)).toBeGreaterThan(46 * 12);

    stream.release();

    expect(stream.retainedBytes).toBe(0);
    expect(stream.retainedSamples).toBe(0);
    stream.feed(pattern);
    expect(stream.retainedBytes).toBe(0);
  });
});

describe("a piece that fails", () => {
  it("is sent three times in all, never again at once when recording stops", async () => {
    const signal = new AbortController().signal;
    const { requests, transcribe } = engine(new Map([[0, () => new Error("engine failed")]]));
    const stream = new DictationPieceStream(RATE, transcribe, signal, { retryDelaysMs: [0, 0] });
    stream.feed(growingPieces(3));

    await expect(stream.finish(signal)).rejects.toThrow("engine failed");
    expect(requests.filter((index) => index === 0)).toHaveLength(3);
  });

  it("is sent once when the engine refused it for good", async () => {
    const signal = new AbortController().signal;
    const { requests, transcribe } = engine(
      new Map([[1, () => new LastingDictationError({ message: "Sign in to dictate." })]]),
    );
    const stream = new DictationPieceStream(RATE, transcribe, signal, { retryDelaysMs: [0, 0] });
    stream.feed(growingPieces(3));

    await expect(stream.finish(signal)).rejects.toThrow("Sign in to dictate.");
    expect(requests.filter((index) => index === 1)).toHaveLength(1);
  });

  it("keeps the pieces heard around it, and Retry sends only what is missing", async () => {
    const signal = new AbortController().signal;
    const failing = new Map<number, () => Error | string>([[1, () => new Error("engine failed")]]);
    const { requests, transcribe } = engine(failing);
    const stream = new DictationPieceStream(RATE, transcribe, signal, {
      retryDelaysMs: [],
      concurrency: 1,
    });
    stream.feed(growingPieces(4));

    await expect(stream.finish(signal)).rejects.toThrow("engine failed");
    // Nothing new starts after the failure; the piece already heard is kept.
    expect(stream.heard).toBe("p0");
    expect(requests).toEqual([0, 1]);

    failing.clear();
    requests.length = 0;
    await expect(stream.retry(new AbortController().signal)).resolves.toBe("p0 p1 p2 p3");
    expect(requests).toEqual([1, 2, 3]);
  });

  it("counts an empty transcript for speech as a failure, not as silence", async () => {
    const signal = new AbortController().signal;
    const failing = new Map<number, () => Error | string>([[1, () => ""]]);
    const { requests, transcribe } = engine(failing);
    const stream = new DictationPieceStream(RATE, transcribe, signal, { retryDelaysMs: [0, 0] });
    stream.feed(growingPieces(3));

    await expect(stream.finish(signal)).rejects.toThrow("Could not transcribe this recording.");
    expect(requests.filter((index) => index === 1)).toHaveLength(3);
    expect(stream.heard).toBe("p0 p2");

    failing.clear();
    await expect(stream.retry(new AbortController().signal)).resolves.toBe("p0 p1 p2");
  });

  it("counts two short stretches of speech joined into one ending as spoken", async () => {
    const audio = recording([
      ["speech", 12],
      ["pause", 0.5],
      ["speech", 0.3],
      ["pause", 9.7],
      ["speech", 0.3],
    ]);
    const pieces = cutDictationPieces(audio, RATE);
    expect(pieces.map((piece) => piece.samples.length / RATE)).toEqual([12.5, 10.3]);
    expect(pieces[1]).toMatchObject({ voiced: 0.6 * RATE, spoken: true });

    const signal = new AbortController().signal;
    const stream = new DictationPieceStream(
      RATE,
      async (samples) => (samples.length / RATE > 12 ? "p0" : ""),
      signal,
      { retryDelaysMs: [0, 0] },
    );
    stream.feed(audio);
    await expect(stream.finish(signal)).rejects.toThrow("Could not transcribe this recording.");
    expect(stream.heard).toBe("p0");
  });

  it("takes an empty transcript for steady microphone noise as silence, not as a failure", async () => {
    const audio = noise(70, 0.02);
    const pieces = cutDictationPieces(audio, RATE);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => piece.speech && !piece.spoken)).toBe(true);

    const signal = new AbortController().signal;
    const stream = new DictationPieceStream(RATE, async () => "", signal);
    stream.feed(audio);
    await expect(stream.finish(signal)).resolves.toBe("");
  });

  it("judges the ending after a cut that moves the frame grid against the whole recording", async () => {
    const audio = gridShiftingRecording();
    const pieces = cutDictationPieces(audio, RATE);
    expect(pieces.map((piece) => piece.end - piece.start)).toEqual([455_200, 25_440]);
    expect(pieces[1]).toMatchObject({ voiced: 25_440, spoken: true });

    // An empty answer for that ending is a lost answer, so the dictation fails instead of
    // finishing as "first".
    const signal = new AbortController().signal;
    const stream = new DictationPieceStream(
      RATE,
      async (samples) => (samples.length > 25_440 ? "first" : ""),
      signal,
      { retryDelaysMs: [0, 0] },
    );
    stream.feed(audio);
    await expect(stream.finish(signal)).rejects.toThrow("Could not transcribe this recording.");
    expect(stream.heard).toBe("first");
  });

  it.each([
    ["a cut that moves the frame grid", () => gridShiftingRecording()],
    [
      "pauses",
      () =>
        recording([
          ["speech", 12],
          ["pause", 1],
          ["speech", 14],
          ["pause", 0.7],
          ["speech", 9],
        ]),
    ],
    [
      "a dip between frames",
      () =>
        recording([
          ["speech", 27.31],
          ["pause", 0.02],
          ["speech", 30],
        ]),
    ],
    ["95 s of unbroken speech", () => recording([["speech", 95]])],
    ["steady microphone noise", () => noise(70, 0.02)],
  ])("feeds the noise floor every 20 ms of the recording once, cut at %s", (_, make) => {
    const audio = make();
    const FRAME = 0.02 * RATE;
    const whole: number[] = [];
    for (let start = 0; start < audio.length; start += FRAME) {
      let sum = 0;
      const end = Math.min(audio.length, start + FRAME);
      for (let index = start; index < end; index += 1) sum += audio[index]! * audio[index]!;
      whole.push(Math.sqrt(sum / (end - start)));
    }
    for (const size of [audio.length, 16_000, 4_099, 333, 37]) {
      const heard = new HeardNoise();
      const pieces: DictationPiece[] = [];
      const cutter = new DictationPieceCutter(RATE, (piece) => pieces.push(piece), heard);
      for (let offset = 0; offset < audio.length; offset += size)
        cutter.push(audio.subarray(offset, offset + size));
      cutter.finish();
      expect(pieces.length).toBeGreaterThan(1);
      expect(heard.levels).toEqual(whole);
    }
  });

  it("still counts speech over that noise as spoken", () => {
    const speech = recording([["speech", 12]]);
    const audio = noise(16, 0.02);
    for (let index = 0; index < speech.length; index += 1)
      audio[2 * RATE + index]! += speech[index]!;
    const pieces = cutDictationPieces(audio, RATE);
    expect(pieces.some((piece) => piece.spoken)).toBe(true);
  });
});

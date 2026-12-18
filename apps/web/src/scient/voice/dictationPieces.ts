// SCIENT-OWNED: engines take one clip per request, so a dictation is cut while it arrives, at the
// first pause once a piece is 10 s long, or else at its quietest moment before 30 s, with nothing
// repeated across a cut. Pieces are transcribed while recording continues. Waiting and failed
// pieces are Blobs, which Chromium keeps outside the page; a failed piece is sent again on Retry.

import { translatableMessage } from "@t3tools/client-runtime/errors";
import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

/** The longest piece. */
const DICTATION_PIECE_MAX_SECONDS = 30;
/** A last piece shorter than this joins the one before when that fits, or is padded with silence. */
const DICTATION_PIECE_MIN_SECONDS = 0.5;
/** A piece is cut at the first pause once it is this long. */
const PAUSE_CUT_AFTER_SECONDS = 10;
const PAUSE_SECONDS = 0.5;
/** Without a pause, the cut goes at the quietest frame of this last stretch before the limit. */
const QUIETEST_SEARCH_SECONDS = 5;
const FRAME_SECONDS = 0.02;
/** Frame loudness below this is quiet. */
const QUIET_RMS = 0.01;
/** A piece this loud for this long holds speech, so an empty transcript for it is a failure. */
const SPOKEN_SECONDS = 0.5;
/** Waits before the second and third attempt at a piece. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000];

let voiceTranscriptionErrorGuard:
  | ((value: unknown) => value is VoiceTranscriptionError)
  | undefined;
/** Built on first use, so a module graph that has not finished loading voice-input still imports. */
export function isVoiceTranscriptionError(value: unknown): value is VoiceTranscriptionError {
  voiceTranscriptionErrorGuard ??= Schema.is(VoiceTranscriptionError);
  return voiceTranscriptionErrorGuard(value);
}

/** An engine refusal that sending again cannot change, such as a sign-in, key or quota. */
export class LastingDictationError extends Schema.TaggedError<LastingDictationError>()(
  "LastingDictationError",
  { message: Schema.String },
) {}
const isLastingDictationError = Schema.is(LastingDictationError);

export type DictationPiece = {
  /** Sample offsets into the recording; `samples` may run past `end` with padding. */
  readonly start: number;
  readonly end: number;
  readonly samples: Float32Array<ArrayBuffer>;
  /** Some frame crossed the speech level. */
  readonly speech: boolean;
  /** Enough of it crossed the level that an empty transcript means a lost answer. */
  readonly spoken: boolean;
};

function rms(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let index = start; index < end; index += 1) sum += samples[index]! * samples[index]!;
  return end > start ? Math.sqrt(sum / (end - start)) : 0;
}

function concat(first: Float32Array, second: Float32Array): Float32Array<ArrayBuffer> {
  const joined = new Float32Array(first.length + second.length);
  joined.set(first);
  joined.set(second, first.length);
  return joined;
}

/**
 * Cuts mono audio into pieces as it arrives; the same audio fed in any chunk sizes gives the same
 * pieces. A piece waits until half a second more arrives, so a shorter ending can join it.
 */
export class DictationPieceCutter {
  private readonly frame: number;
  private readonly max: number;
  private readonly pauseAfter: number;
  private readonly pause: number;
  private readonly min: number;
  private readonly spokenLength: number;
  private readonly searchFrom: number;
  private readonly buffer: Float32Array<ArrayBuffer>;
  /** Loudness of each analyzed frame of the piece being cut. */
  private readonly levels: Float32Array;
  /** Recording offset of `buffer[0]`. */
  private offset = 0;
  private length = 0;
  private analyzed = 0;
  private frames = 0;
  private voiced = 0;
  private quiet = 0;
  private held: DictationPiece | null = null;

  constructor(
    sampleRate: number,
    private readonly emit: (piece: DictationPiece) => void,
  ) {
    this.frame = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
    this.max = Math.round(sampleRate * DICTATION_PIECE_MAX_SECONDS);
    this.pauseAfter = Math.round(sampleRate * PAUSE_CUT_AFTER_SECONDS);
    this.pause = Math.round(sampleRate * PAUSE_SECONDS);
    this.min = Math.round(sampleRate * DICTATION_PIECE_MIN_SECONDS);
    this.spokenLength = Math.round(sampleRate * SPOKEN_SECONDS);
    this.searchFrom = this.max - Math.round(sampleRate * QUIETEST_SEARCH_SECONDS);
    this.buffer = new Float32Array(this.max);
    this.levels = new Float32Array(Math.ceil(this.max / this.frame));
  }

  /** Audio held in memory: the piece being cut and the one kept back. */
  get retainedSamples(): number {
    return this.length + (this.held?.samples.length ?? 0);
  }

  push(samples: Float32Array): void {
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(samples.length - offset, this.max - this.length);
      this.buffer.set(samples.subarray(offset, offset + take), this.length);
      this.length += take;
      offset += take;
      this.analyze(false);
    }
  }

  /** Ends the recording: emits every piece still held. */
  finish(): void {
    this.analyze(true);
    if (this.length > 0) {
      const tail = this.buffer.slice(0, this.length);
      const end = this.offset + this.length;
      const held = this.held;
      const speech = this.voiced > 0;
      const spoken = this.voiced >= this.spokenLength;
      if (held && tail.length < this.min && held.samples.length + tail.length <= this.max) {
        this.held = {
          start: held.start,
          end,
          samples: concat(held.samples, tail),
          speech: held.speech || speech,
          spoken: held.spoken || spoken,
        };
      } else {
        this.release({
          start: this.offset,
          end,
          samples:
            tail.length < this.min ? concat(tail, new Float32Array(this.min - tail.length)) : tail,
          speech,
          spoken,
        });
      }
    }
    this.offset += this.length;
    this.length = 0;
    this.restart();
    const held = this.held;
    this.held = null;
    if (held) this.emit(held);
  }

  private restart(): void {
    this.analyzed = 0;
    this.frames = 0;
    this.voiced = 0;
    this.quiet = 0;
  }

  private analyze(ending: boolean): void {
    for (;;) {
      const whole = this.length - this.analyzed >= this.frame;
      // A short last frame counts at the end, or when the piece is full.
      const partial = (ending || this.length === this.max) && this.length > this.analyzed;
      if (!whole && !partial) break;
      const end = Math.min(this.length, this.analyzed + this.frame);
      const level = rms(this.buffer, this.analyzed, end);
      this.levels[this.frames] = level;
      this.frames += 1;
      if (level >= QUIET_RMS) {
        this.voiced += end - this.analyzed;
        this.quiet = 0;
      } else this.quiet += end - this.analyzed;
      this.analyzed = end;
      if (this.voiced > 0 && this.quiet >= this.pause && this.analyzed >= this.pauseAfter)
        this.cut(this.analyzed, this.frames);
      else if (this.analyzed >= this.max) this.cutAtQuietest();
    }
    // An ending this long no longer joins the piece kept back, so that piece can go.
    if (this.held && !ending && this.length >= this.min) {
      const held = this.held;
      this.held = null;
      this.emit(held);
    }
  }

  /** No pause came in time: cut in the middle of the quietest frame near the limit. */
  private cutAtQuietest(): void {
    let quietest = this.frames - 1;
    for (let index = this.frames - 1; index * this.frame >= this.searchFrom; index -= 1) {
      if (this.levels[index]! < this.levels[quietest]!) quietest = index;
    }
    const start = quietest * this.frame;
    const at = Math.min(this.length, start + Math.ceil(this.frame / 2));
    this.cut(at, quietest + 1);
  }

  /** Emits `[0, at)`; `frames` of it were analyzed. What follows is analyzed again as a new piece. */
  private cut(at: number, frames: number): void {
    let voiced = 0;
    for (let index = 0; index < frames; index += 1) {
      if (this.levels[index]! >= QUIET_RMS)
        voiced += Math.min(this.frame, this.length - index * this.frame);
    }
    const piece = {
      start: this.offset,
      end: this.offset + at,
      samples: this.buffer.slice(0, at),
      speech: voiced > 0,
      spoken: voiced >= this.spokenLength,
    };
    this.buffer.copyWithin(0, at, this.length);
    this.offset += at;
    this.length -= at;
    this.restart();
    this.release(piece);
  }

  private release(piece: DictationPiece): void {
    const previous = this.held;
    this.held = piece;
    if (previous) this.emit(previous);
  }
}

/** Cuts a whole recording at once, exactly as the stream cuts it while it arrives. */
export function cutDictationPieces(
  samples: Float32Array,
  sampleRate: number,
): readonly DictationPiece[] {
  const pieces: DictationPiece[] = [];
  const cutter = new DictationPieceCutter(sampleRate, (piece) => pieces.push(piece));
  cutter.push(samples);
  cutter.finish();
  return pieces;
}

type Slot = {
  /** Kept until a transcript arrives, so a failed piece can be sent again. */
  audio: Blob | null;
  readonly spoken: boolean;
  text: string | null;
  /** Why the last attempt failed, once no attempt is left. */
  error: unknown;
  /** Attempts in progress, started while recording; they settle without throwing. */
  sending: Promise<void> | null;
};

const notTranscribed = () =>
  new VoiceTranscriptionError({
    code: "transcription-failed",
    ...translatableMessage(msg("Could not transcribe this recording.")),
  });

function retryable(error: unknown): boolean {
  if (isLastingDictationError(error)) return false;
  return !(
    isVoiceTranscriptionError(error) &&
    (error.code === "cancelled" || error.code === "unavailable")
  );
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Transcribes a recording while it arrives, skipping silence once it has speech. A failed piece is
 * tried twice more unless refused for good; `finish` then fails, keeping the heard text and the
 * failed audio, and `retry` sends only what is missing.
 */
export class DictationPieceStream {
  private readonly cutter: DictationPieceCutter;
  private readonly slots: Slot[] = [];
  /** Pieces before any speech, sent only if the recording never has any. */
  private silent: Slot[] = [];
  private heardSpeech = false;
  private recording = true;
  /** A piece failed for good: nothing new is sent until `retry`. */
  private halted = false;
  private next = 0;
  private running = 0;
  private decoded = 0;

  constructor(
    sampleRate: number,
    private readonly transcribe: (samples: Float32Array, signal: AbortSignal) => Promise<string>,
    private readonly signal: AbortSignal,
    private readonly options: {
      readonly concurrency?: number;
      readonly retryDelaysMs?: readonly number[];
    } = {},
  ) {
    this.cutter = new DictationPieceCutter(sampleRate, (piece) => this.take(piece));
  }

  /** Audio held in memory: the pieces being cut and the ones being sent. */
  get retainedSamples(): number {
    return this.cutter.retainedSamples + this.decoded;
  }

  /** What the pieces transcribed so far say, in order. */
  get heard(): string {
    return joinDictationPieces(this.slots.map((slot) => slot.text ?? ""));
  }

  feed(samples: Float32Array): void {
    if (this.recording && !this.signal.aborted) this.cutter.push(samples);
  }

  /** Ends the recording; fails if a piece could not be transcribed, keeping it for `retry`. */
  finish(signal: AbortSignal): Promise<string> {
    if (this.recording) {
      this.recording = false;
      this.cutter.finish();
      if (!this.heardSpeech) this.slots.push(...this.silent);
      this.silent = [];
    }
    return this.settle(AbortSignal.any([signal, this.signal]));
  }

  /** Sends again only the pieces without a transcript. */
  retry(signal: AbortSignal): Promise<string> {
    this.halted = false;
    for (const slot of this.slots) if (slot.text === null) slot.error = undefined;
    return this.settle(signal);
  }

  private get concurrency(): number {
    return this.options.concurrency ?? 3;
  }

  private async settle(signal: AbortSignal): Promise<string> {
    let index = 0;
    const worker = async () => {
      while (!this.halted && index < this.slots.length) {
        const slot = this.slots[index]!;
        index += 1;
        if (slot.sending) await slot.sending;
        else if (slot.text === null && slot.error === undefined) await this.attempt(slot, signal);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, this.slots.length) }, () => worker()),
    );
    // A failure stops the workers early; pieces already on their way still finish.
    await Promise.all(this.slots.map((slot) => slot.sending));
    signal.throwIfAborted();
    if (this.slots.some((slot) => slot.text === null))
      throw this.slots.find((slot) => slot.error !== undefined)?.error ?? notTranscribed();
    return this.heard;
  }

  private take(piece: DictationPiece): void {
    const slot: Slot = {
      audio: new Blob([piece.samples]),
      spoken: piece.spoken,
      text: null,
      error: undefined,
      sending: null,
    };
    if (piece.speech) {
      this.heardSpeech = true;
      this.silent = [];
      this.slots.push(slot);
      this.pump();
    } else if (!this.heardSpeech) this.silent.push(slot);
  }

  private pump(): void {
    while (
      this.recording &&
      !this.halted &&
      !this.signal.aborted &&
      this.running < this.concurrency &&
      this.next < this.slots.length
    ) {
      const slot = this.slots[this.next]!;
      this.next += 1;
      this.running += 1;
      slot.sending = this.attempt(slot, this.signal).finally(() => {
        slot.sending = null;
        this.running -= 1;
        this.pump();
      });
    }
  }

  /** Sends a piece, then again after each delay while the failure may pass. Never throws. */
  private async attempt(slot: Slot, signal: AbortSignal): Promise<void> {
    const delays = this.options.retryDelaysMs ?? RETRY_DELAYS_MS;
    for (let tried = 0; ; tried += 1) {
      try {
        await this.send(slot, signal);
        return;
      } catch (error) {
        if (signal.aborted) return;
        const delay = delays[tried];
        if (delay === undefined || !retryable(error)) {
          slot.error = error;
          this.halted = true;
          return;
        }
        try {
          await wait(delay, signal);
        } catch {
          return;
        }
      }
    }
  }

  private async send(slot: Slot, signal: AbortSignal): Promise<void> {
    if (slot.text !== null || !slot.audio) return;
    const samples = new Float32Array(await slot.audio.arrayBuffer());
    signal.throwIfAborted();
    this.decoded += samples.length;
    try {
      const text = await this.transcribe(samples, signal);
      // Speech the engine returned nothing for is missing, not silence.
      if (slot.spoken && !text.trim()) throw notTranscribed();
      slot.text = text;
      slot.audio = null;
    } finally {
      this.decoded -= samples.length;
    }
  }
}

/** Joins piece transcripts in order; pieces never repeat audio, so every word is kept. */
export function joinDictationPieces(texts: readonly string[]): string {
  return texts
    .map((text) => text.trim())
    .filter(Boolean)
    .join(" ");
}

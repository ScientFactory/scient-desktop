// SCIENT-OWNED: engines take one clip per request, so a dictation is cut while it arrives, at the
// first pause once a piece is 10 s long or at 30 s, and pieces are transcribed while recording
// continues. A cut without a pause repeats a second, deduplicated where pieces meet. Waiting pieces
// are Blobs, which Chromium keeps outside the page and pages to disk.

import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import * as Schema from "effect/Schema";

/** Audio a piece cut without a pause repeats from the one before. */
export const DICTATION_PIECE_OVERLAP_SECONDS = 1;
/** The longest piece, its repeated second included. */
export const DICTATION_PIECE_MAX_SECONDS = 30;
/** A last piece shorter than this joins the one before when that fits, or is padded with silence. */
export const DICTATION_PIECE_MIN_SECONDS = 0.5;
/** A piece is cut at the first pause once it is this long. */
const PAUSE_CUT_AFTER_SECONDS = 10;
const PAUSE_SECONDS = 0.5;
const FRAME_SECONDS = 0.02;
/** Frame loudness below this is quiet. */
const QUIET_RMS = 0.01;
/** The most words one second of overlap can repeat. */
const MAX_REPEATED_WORDS = 8;
/** Waits before each new attempt at a piece that failed. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000];

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

export type DictationPiece = {
  /** Sample offsets into the recording; `samples` may run past `end` with padding. */
  readonly start: number;
  readonly end: number;
  readonly samples: Float32Array<ArrayBuffer>;
  /** Starts with the last second of the piece before. */
  readonly overlaps: boolean;
  /** Its own audio, past any repeated second, crossed the speech level. */
  readonly speech: boolean;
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
 * pieces. A piece cut at a pause waits until half a second more arrives, so a shorter ending can
 * join it.
 */
export class DictationPieceCutter {
  private readonly frame: number;
  private readonly max: number;
  private readonly overlap: number;
  private readonly pauseAfter: number;
  private readonly pause: number;
  private readonly min: number;
  private readonly buffer: Float32Array<ArrayBuffer>;
  /** Recording offset of `buffer[0]`. */
  private offset = 0;
  private length = 0;
  /** Samples whose loudness is counted; the repeated second is not counted again. */
  private analyzed = 0;
  /** Leading samples repeated from the piece before. */
  private repeated = 0;
  private speech = false;
  private quiet = 0;
  private held: DictationPiece | null = null;

  constructor(
    sampleRate: number,
    private readonly emit: (piece: DictationPiece) => void,
  ) {
    this.frame = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
    this.max = Math.round(sampleRate * DICTATION_PIECE_MAX_SECONDS);
    this.overlap = Math.round(sampleRate * DICTATION_PIECE_OVERLAP_SECONDS);
    this.pauseAfter = Math.round(sampleRate * PAUSE_CUT_AFTER_SECONDS);
    this.pause = Math.round(sampleRate * PAUSE_SECONDS);
    this.min = Math.round(sampleRate * DICTATION_PIECE_MIN_SECONDS);
    this.buffer = new Float32Array(this.max);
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
    if (this.length > this.repeated) {
      const tail = this.buffer.slice(0, this.length);
      const end = this.offset + this.length;
      const held = this.held;
      if (
        held &&
        this.repeated === 0 &&
        tail.length < this.min &&
        held.samples.length + tail.length <= this.max
      ) {
        this.held = {
          start: held.start,
          end,
          samples: concat(held.samples, tail),
          overlaps: held.overlaps,
          speech: held.speech || this.speech,
        };
      } else {
        this.release({
          start: this.offset,
          end,
          samples:
            tail.length < this.min ? concat(tail, new Float32Array(this.min - tail.length)) : tail,
          overlaps: this.repeated > 0,
          speech: this.speech,
        });
      }
    }
    this.offset += this.length;
    this.length = 0;
    this.analyzed = 0;
    this.repeated = 0;
    this.speech = false;
    this.quiet = 0;
    const held = this.held;
    this.held = null;
    if (held) this.emit(held);
  }

  private analyze(ending: boolean): void {
    for (;;) {
      const whole = this.length - this.analyzed >= this.frame;
      // A short last frame counts at the end, or when the piece is full.
      const partial = (ending || this.length === this.max) && this.length > this.analyzed;
      if (!whole && !partial) break;
      const end = Math.min(this.length, this.analyzed + this.frame);
      if (rms(this.buffer, this.analyzed, end) >= QUIET_RMS) {
        this.speech = true;
        this.quiet = 0;
      } else this.quiet += end - this.analyzed;
      this.analyzed = end;
      if (this.analyzed >= this.max) this.cut(this.analyzed, true);
      else if (this.speech && this.quiet >= this.pause && this.analyzed >= this.pauseAfter)
        this.cut(this.analyzed, false);
    }
    // An ending this long no longer joins the piece kept back, so that piece can go.
    if (this.held && !ending && (this.repeated > 0 || this.length - this.repeated >= this.min)) {
      const held = this.held;
      this.held = null;
      this.emit(held);
    }
  }

  private cut(at: number, forced: boolean): void {
    const piece = {
      start: this.offset,
      end: this.offset + at,
      samples: this.buffer.slice(0, at),
      overlaps: this.repeated > 0,
      speech: this.speech,
    };
    const keepFrom = forced ? at - this.overlap : at;
    this.buffer.copyWithin(0, keepFrom, this.length);
    this.offset += keepFrom;
    this.length -= keepFrom;
    this.analyzed = at - keepFrom;
    this.repeated = forced ? this.overlap : 0;
    this.speech = false;
    this.quiet = 0;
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
  readonly overlaps: boolean;
  audio: Blob | null;
  text: string | null;
  /** A send started while recording; it settles without throwing. */
  sending: Promise<void> | null;
};

function retryable(error: unknown): boolean {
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
 * Transcribes a recording while it arrives. Silence is skipped once the recording has speech; a
 * recording with none, as from a quiet microphone, is sent whole so the engine decides. A piece that
 * fails while recording waits, with the rest, until the recording ends, then is tried again.
 */
export class DictationPieceStream {
  private readonly cutter: DictationPieceCutter;
  private readonly slots: Slot[] = [];
  /** Pieces before any speech, sent only if the recording never has any. */
  private silent: Slot[] = [];
  private heardSpeech = false;
  private previousSent = false;
  private next = 0;
  private running = 0;
  /** No new piece starts in the background: after a failure, or once `finish` sends the rest. */
  private paused = false;
  private decoded = 0;
  private readonly failed = new AbortController();
  private readonly signal: AbortSignal;

  constructor(
    sampleRate: number,
    private readonly transcribe: (samples: Float32Array, signal: AbortSignal) => Promise<string>,
    signal: AbortSignal,
    private readonly options: {
      readonly concurrency?: number;
      readonly retryDelaysMs?: readonly number[];
    } = {},
  ) {
    this.signal = AbortSignal.any([signal, this.failed.signal]);
    this.cutter = new DictationPieceCutter(sampleRate, (piece) => this.take(piece));
  }

  /** Audio held in memory: the pieces being cut and the ones being sent. */
  get retainedSamples(): number {
    return this.cutter.retainedSamples + this.decoded;
  }

  feed(samples: Float32Array): void {
    if (!this.signal.aborted) this.cutter.push(samples);
  }

  async finish(signal: AbortSignal): Promise<string> {
    this.cutter.finish();
    if (!this.heardSpeech) this.slots.push(...this.silent);
    this.silent = [];
    this.paused = true;
    const pieceSignal = AbortSignal.any([signal, this.signal]);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < this.slots.length) {
        const slot = this.slots[nextIndex]!;
        nextIndex += 1;
        try {
          if (slot.sending) await slot.sending;
          if (slot.text === null) await this.sendWithRetries(slot, pieceSignal);
        } catch (error) {
          this.failed.abort(error);
          throw error;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, this.slots.length) }, () => worker()),
    );
    return joinDictationPieces(
      this.slots.map((slot) => ({ text: slot.text ?? "", overlaps: slot.overlaps })),
    );
  }

  private get concurrency(): number {
    return this.options.concurrency ?? 3;
  }

  private take(piece: DictationPiece): void {
    const slot = (overlaps: boolean): Slot => ({
      overlaps,
      audio: new Blob([piece.samples]),
      text: null,
      sending: null,
    });
    if (piece.speech) {
      this.heardSpeech = true;
      this.silent = [];
      this.slots.push(slot(piece.overlaps && this.previousSent));
      this.previousSent = true;
      this.pump();
      return;
    }
    this.previousSent = false;
    if (!this.heardSpeech) this.silent.push(slot(piece.overlaps && this.silent.length > 0));
  }

  private pump(): void {
    while (
      !this.paused &&
      !this.signal.aborted &&
      this.running < this.concurrency &&
      this.next < this.slots.length
    ) {
      const slot = this.slots[this.next]!;
      this.next += 1;
      this.running += 1;
      slot.sending = this.send(slot, this.signal).then(
        () => undefined,
        () => {
          this.paused = true;
        },
      );
      void slot.sending.then(() => {
        slot.sending = null;
        this.running -= 1;
        this.pump();
      });
    }
  }

  private async sendWithRetries(slot: Slot, signal: AbortSignal): Promise<void> {
    const delays = this.options.retryDelaysMs ?? RETRY_DELAYS_MS;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.send(slot, signal);
        return;
      } catch (error) {
        signal.throwIfAborted();
        const delay = delays[attempt];
        if (delay === undefined || !retryable(error)) throw error;
        await wait(delay, signal);
      }
    }
  }

  private async send(slot: Slot, signal: AbortSignal): Promise<void> {
    if (slot.text !== null || !slot.audio) return;
    const samples = new Float32Array(await slot.audio.arrayBuffer());
    signal.throwIfAborted();
    this.decoded += samples.length;
    try {
      slot.text = await this.transcribe(samples, signal);
      slot.audio = null;
    } finally {
      this.decoded -= samples.length;
    }
  }
}

const normalize = (word: string) => word.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Where `next` repeats the end of `previous`. The repeat is kept from `next`, whose punctuation
 * runs on into its own words. An edge word is dropped only when it is part of a word the other
 * piece heard whole: the start of the word after the repeat, or the end of the word before it.
 */
function repeatedWords(previous: readonly string[], next: readonly string[]) {
  const before = previous.map(normalize);
  const after = next.map(normalize);
  let best: { readonly dropPrevious: number; readonly dropNext: number } | null = null;
  let bestLength = 0;
  for (const trailing of [0, 1]) {
    for (const leading of [0, 1]) {
      const fragments = trailing + leading;
      const longest = Math.min(
        MAX_REPEATED_WORDS,
        before.length - trailing,
        after.length - leading,
      );
      for (let length = longest; length >= (fragments ? 2 : 1); length -= 1) {
        if (length <= bestLength) break;
        const tailStart = before.length - trailing - length;
        const tail = before.slice(tailStart, before.length - trailing);
        const head = after.slice(leading, leading + length);
        if (!tail.every((word, index) => word.length > 0 && word === head[index])) continue;
        const trailingPart = before.at(-1) ?? "";
        if (trailing && !(trailingPart && (after[leading + length] ?? "").startsWith(trailingPart)))
          continue;
        const leadingPart = after[0] ?? "";
        if (leading && !(leadingPart && (before[tailStart - 1] ?? "").endsWith(leadingPart)))
          continue;
        best = { dropPrevious: trailing + length, dropNext: leading };
        bestLength = length;
        break;
      }
    }
  }
  return best;
}

/** Joins piece transcripts in order, dropping words an overlapping piece heard twice. */
export function joinDictationPieces(
  pieces: readonly { readonly text: string; readonly overlaps: boolean }[],
): string {
  let words: string[] = [];
  for (const piece of pieces) {
    const next = piece.text.trim().split(/\s+/u).filter(Boolean);
    if (next.length === 0) continue;
    const repeated = piece.overlaps ? repeatedWords(words, next) : null;
    if (repeated) {
      words = words.slice(0, words.length - repeated.dropPrevious);
      words.push(...next.slice(repeated.dropNext));
    } else words.push(...next);
  }
  return words.join(" ");
}

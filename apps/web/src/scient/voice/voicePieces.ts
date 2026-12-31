// Engines take at most three minutes of audio per request, so a longer dictation is cut while it is
// recorded: at a pause once a piece is two minutes long, or else at its quietest moment before the
// limit. Pieces meet exactly and never repeat audio. A shorter dictation stays one piece.

import * as Base64 from "effect/encoding/Base64";

import {
  VOICE_CLIP_SAMPLE_RATE_HZ,
  encodeWavBytes,
  encodeWavClip,
  type VoiceWavClip,
} from "./voiceWavEncoder.ts";

/** Below the 180 s a dictation request may hold, with room for a short ending. */
export const VOICE_PIECE_MAX_SECONDS = 175;
/** From here on, the first pause ends the piece. */
const PAUSE_CUT_AFTER_SECONDS = 120;
const PAUSE_SECONDS = 0.5;
/** Without a pause, the cut goes after the quietest frame of this last stretch. */
const QUIETEST_SEARCH_SECONDS = 15;
/** An ending shorter than this joins the piece before it. */
const MIN_ENDING_SECONDS = 0.5;
const FRAME_SECONDS = 0.02;
/** Frame loudness below this is quiet. */
const QUIET_RMS = 0.01;
/** A piece with no frame this loud holds nothing at all. */
const SILENT_RMS = 0.002;
/** This much audio above the spoken level is speech, so an empty transcript for it is a failure. */
const SPOKEN_SECONDS = 0.5;
/** Speech stands this far above the recording's quietest frames. */
const SPOKEN_OVER_NOISE = 3;
const NOISE_PERCENTILE = 0.02;
const LEVEL_FLOOR_DB = -120;
const LEVEL_STEPS_PER_DB = 2;

/** The level that the quietest fiftieth of a recording's frames stay under. */
class NoiseFloor {
  private readonly counts = new Uint32Array(-LEVEL_FLOOR_DB * LEVEL_STEPS_PER_DB + 1);
  private total = 0;

  add(level: number): void {
    const step = Math.round(
      (20 * Math.log10(Math.max(level, 1e-6)) - LEVEL_FLOOR_DB) * LEVEL_STEPS_PER_DB,
    );
    this.counts[Math.max(0, Math.min(this.counts.length - 1, step))]! += 1;
    this.total += 1;
  }

  get level(): number {
    let seen = 0;
    for (let step = 0; step < this.counts.length; step += 1) {
      seen += this.counts[step]!;
      if (seen > 0 && seen >= this.total * NOISE_PERCENTILE)
        return 10 ** ((step / LEVEL_STEPS_PER_DB + LEVEL_FLOOR_DB) / 20);
    }
    return 0;
  }
}

export interface CutVoicePiece {
  /** Sample offsets into the recording. */
  readonly start: number;
  readonly end: number;
  readonly samples: Float32Array<ArrayBuffer>;
  readonly spoken: boolean;
  readonly silent: boolean;
  /** Samples above the spoken level. */
  readonly voiced: number;
}

function rms(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let index = start; index < end; index += 1) sum += samples[index]! * samples[index]!;
  return end > start ? Math.sqrt(sum / (end - start)) : 0;
}

function joinPieces(first: CutVoicePiece, second: CutVoicePiece, spokenLength: number) {
  const samples = new Float32Array(first.samples.length + second.samples.length);
  samples.set(first.samples);
  samples.set(second.samples, first.samples.length);
  const voiced = first.voiced + second.voiced;
  return {
    start: first.start,
    end: second.end,
    samples,
    voiced,
    spoken: voiced >= spokenLength,
    silent: first.silent && second.silent,
  };
}

/** Cuts mono audio as it arrives. The same audio in any chunk sizes gives the same pieces. */
export class VoicePieceCutter {
  private readonly frame: number;
  private readonly maxFrames: number;
  private readonly pauseFrames: number;
  private readonly pauseAfterFrames: number;
  private readonly searchFrames: number;
  private readonly minEnding: number;
  private readonly spokenLength: number;
  private readonly buffer: Float32Array<ArrayBuffer>;
  /** Loudness of each whole frame in `buffer`. */
  private readonly levels: Float32Array;
  private readonly noise = new NoiseFloor();
  private offset = 0;
  private length = 0;
  private frames = 0;
  private quietFrames = 0;
  private loud = false;
  /** Kept until enough follows it that a short ending can no longer join it. */
  private held: CutVoicePiece | null = null;

  constructor(
    sampleRate: number,
    private readonly emit: (piece: CutVoicePiece) => void,
  ) {
    this.frame = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
    this.maxFrames = Math.floor((sampleRate * VOICE_PIECE_MAX_SECONDS) / this.frame);
    this.pauseFrames = Math.ceil((sampleRate * PAUSE_SECONDS) / this.frame);
    this.pauseAfterFrames = Math.ceil((sampleRate * PAUSE_CUT_AFTER_SECONDS) / this.frame);
    this.searchFrames = Math.floor((sampleRate * QUIETEST_SEARCH_SECONDS) / this.frame);
    this.minEnding = Math.round(sampleRate * MIN_ENDING_SECONDS);
    this.spokenLength = Math.round(sampleRate * SPOKEN_SECONDS);
    this.buffer = new Float32Array(this.maxFrames * this.frame);
    this.levels = new Float32Array(this.maxFrames);
  }

  push(samples: Float32Array): void {
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(samples.length - offset, this.buffer.length - this.length);
      this.buffer.set(samples.subarray(offset, offset + take), this.length);
      this.length += take;
      offset += take;
      this.analyze();
    }
  }

  /** Ends the recording: emits what comes before its last piece and returns that one. */
  finish(): CutVoicePiece | null {
    const held = this.held;
    this.held = null;
    if (this.length === 0) return held;
    const partial = this.frames * this.frame;
    if (partial < this.length) {
      const level = rms(this.buffer, partial, this.length);
      this.levels[this.frames] = level;
      this.noise.add(level);
      this.frames += 1;
    }
    const last = this.take(this.length, this.frames);
    if (!held) return last;
    if (last.samples.length < this.minEnding) return joinPieces(held, last, this.spokenLength);
    this.emit(held);
    return last;
  }

  private analyze(): void {
    while (this.length - this.frames * this.frame >= this.frame) {
      const start = this.frames * this.frame;
      const level = rms(this.buffer, start, start + this.frame);
      this.levels[this.frames] = level;
      this.noise.add(level);
      this.frames += 1;
      this.track(level);
      if (this.loud && this.quietFrames >= this.pauseFrames && this.frames >= this.pauseAfterFrames)
        this.cut(this.frames);
      else if (this.frames >= this.maxFrames) this.cut(this.quietestCut());
    }
    if (this.held && this.length >= this.minEnding) {
      const held = this.held;
      this.held = null;
      this.emit(held);
    }
  }

  private track(level: number): void {
    if (level >= QUIET_RMS) {
      this.loud = true;
      this.quietFrames = 0;
    } else this.quietFrames += 1;
  }

  private quietestCut(): number {
    let quietest = this.frames - 1;
    for (let index = quietest; index >= this.frames - this.searchFrames; index -= 1)
      if (this.levels[index]! < this.levels[quietest]!) quietest = index;
    return quietest + 1;
  }

  private cut(frames: number): void {
    const piece = this.take(frames * this.frame, frames);
    if (this.held) this.emit(this.held);
    this.held = piece;
  }

  /** Removes the first `length` samples, which are `frames` frames, from the buffer. */
  private take(length: number, frames: number): CutVoicePiece {
    const spokenLevel = Math.max(QUIET_RMS, SPOKEN_OVER_NOISE * this.noise.level);
    let voiced = 0;
    let silent = true;
    for (let index = 0; index < frames; index += 1) {
      const level = this.levels[index]!;
      if (level >= SILENT_RMS) silent = false;
      if (level >= spokenLevel) voiced += Math.min(this.frame, length - index * this.frame);
    }
    const piece = {
      start: this.offset,
      end: this.offset + length,
      samples: this.buffer.slice(0, length),
      spoken: voiced >= this.spokenLength,
      silent,
      voiced,
    };
    this.buffer.copyWithin(0, length, this.length);
    this.levels.copyWithin(0, frames, this.frames);
    this.offset += length;
    this.length -= length;
    this.frames -= frames;
    this.quietFrames = 0;
    this.loud = false;
    for (let index = 0; index < this.frames; index += 1) this.track(this.levels[index]!);
    return piece;
  }
}

/** The recording's last piece, which for most dictations is all of it, ready to send. */
export function encodeVoicePiece(piece: CutVoicePiece, sampleRate: number): VoiceWavClip | null {
  const clip = encodeWavClip([piece.samples], sampleRate);
  return clip.durationMs > 0 ? { ...clip, spoken: piece.spoken } : null;
}

interface VoicePieceSlot {
  /** Null once its transcript arrived. A Blob, which Chromium can move out of memory. */
  audio: Blob | VoiceWavClip | null;
  readonly durationMs: number;
  /** Undefined where the recorder did not say. */
  readonly spoken: boolean | undefined;
  readonly silent: boolean;
  text: string | null;
}

/** The transcript of a stretch of speech came back empty. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- plain promise API; callers branch on instanceof.
export class EmptyVoicePieceError extends Error {}

export interface VoicePieceEngine {
  /** Requests this engine takes at once. */
  readonly concurrency: number;
  readonly transcribe: (clip: VoiceWavClip) => Promise<string>;
  /** Hears several pieces as the one recording they are, up to `maxMs`. */
  readonly whole?: {
    readonly maxMs: number;
    readonly transcribe: (pieces: readonly Blob[]) => Promise<string>;
  };
}

/** A dictation's audio, in order, with the text heard so far. */
export class VoicePieces {
  private readonly slots: VoicePieceSlot[] = [];

  constructor(clip?: VoiceWavClip | null) {
    if (clip) this.addClip(clip);
  }

  get count(): number {
    return this.slots.length;
  }

  get durationMs(): number {
    return this.slots.reduce((sum, slot) => sum + slot.durationMs, 0);
  }

  /** Recover only an unbroken prefix. Later text must follow a missing piece on Retry. */
  get heard(): string {
    const prefix: string[] = [];
    for (const slot of this.slots) {
      if (slot.text === null) break;
      prefix.push(slot.text);
    }
    return joinVoicePieces(prefix);
  }

  /** Whether audio without a transcript is left that may hold speech. */
  get canRetry(): boolean {
    return this.slots.some((slot) => slot.audio !== null && slot.spoken !== false);
  }

  /** Takes the text heard so far, so a later retry adds only what was missing. */
  takeHeard(): string {
    const { heard } = this;
    for (const slot of this.slots) {
      if (slot.text === null) break;
      slot.text = "";
    }
    return heard;
  }

  get retainedBytes(): number {
    return this.slots.reduce(
      (sum, { audio }) =>
        sum + (audio instanceof Blob ? audio.size : (audio?.wavBytes?.byteLength ?? 0)),
      0,
    );
  }

  /** Adds a piece cut while recording goes on. */
  add(piece: CutVoicePiece, sampleRate: number): void {
    const { wavBytes, durationMs } = encodeWavBytes([piece.samples], sampleRate);
    if (durationMs === 0) return;
    this.slots.push({
      audio: new Blob([wavBytes]),
      durationMs,
      spoken: piece.spoken,
      silent: piece.silent,
      text: null,
    });
  }

  /** Adds the recording's last piece. */
  addClip(clip: VoiceWavClip): void {
    this.slots.push({
      audio: clip,
      durationMs: clip.durationMs,
      spoken: clip.spoken,
      silent: false,
      text: null,
    });
  }

  /**
   * Transcribes the pieces that have no text yet and returns the whole. A failure lets requests
   * under way finish, starts no more, and leaves what was heard and the missing audio in place.
   */
  async transcribe(engine: VoicePieceEngine, signal: AbortSignal): Promise<string> {
    const single = this.slots.length === 1;
    const missing = this.slots.filter((slot) => slot.text === null);
    // Complete silence beside other audio has nothing to hear, and engines may invent words for it.
    for (const slot of missing) if (slot.silent && !single) settle(slot, "");
    const waiting = missing.filter((slot) => slot.text === null);
    if (engine.whole && waiting.length > 1) await this.transcribeWhole(engine.whole, signal);
    let failed = false;
    let failure: unknown;
    const queue = waiting.filter((slot) => slot.text === null);
    const worker = async () => {
      for (let slot = queue.shift(); slot && !failed; slot = queue.shift()) {
        try {
          signal.throwIfAborted();
          const text = await engine.transcribe(await sendableClip(slot));
          signal.throwIfAborted();
          if (!single && slot.spoken && !text.trim())
            throw new EmptyVoicePieceError("Part of the recording came back empty.");
          // Another engine may hear what this one did not.
          if (!single || text.trim()) settle(slot, text);
        } catch (error) {
          failure ??= error;
          failed = true;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(engine.concurrency, queue.length) }, () => worker()),
    );
    signal.throwIfAborted();
    if (failed) throw failure;
    return this.heard;
  }

  /** Neighbouring pieces go out together; if that fails, each is sent by itself instead. */
  private async transcribeWhole(
    whole: NonNullable<VoicePieceEngine["whole"]>,
    signal: AbortSignal,
  ): Promise<void> {
    for (let index = 0; index < this.slots.length;) {
      const run: VoicePieceSlot[] = [];
      let duration = 0;
      for (const slot of this.slots.slice(index)) {
        if (slot.text !== null || !slot.audio || duration + slot.durationMs > whole.maxMs) break;
        run.push(slot);
        duration += slot.durationMs;
      }
      index += Math.max(1, run.length);
      if (run.length < 2) continue;
      try {
        const text = await whole.transcribe(run.map((slot) => pieceBlob(slot.audio!)));
        signal.throwIfAborted();
        if (!text.trim() && run.some((slot) => slot.spoken)) return;
        for (const [position, slot] of run.entries()) settle(slot, position === 0 ? text : "");
      } catch {
        signal.throwIfAborted();
        return;
      }
    }
  }
}

function settle(slot: VoicePieceSlot, text: string): void {
  slot.text = text;
  slot.audio = null;
}

const pieceBlob = (audio: Blob | VoiceWavClip) =>
  audio instanceof Blob ? audio : new Blob([audio.wavBytes as Uint8Array<ArrayBuffer>]);

async function sendableClip(slot: VoicePieceSlot): Promise<VoiceWavClip> {
  const audio = slot.audio!;
  if (!(audio instanceof Blob)) return audio;
  const wavBytes = new Uint8Array(await audio.arrayBuffer());
  return {
    wavBytes,
    base64: Base64.encode(wavBytes),
    sampleRateHz: VOICE_CLIP_SAMPLE_RATE_HZ,
    durationMs: slot.durationMs,
    ...(slot.spoken === undefined ? {} : { spoken: slot.spoken }),
  };
}

/** Pieces never repeat audio, so every word is kept. */
export function joinVoicePieces(texts: readonly string[]): string {
  return texts
    .map((text) => text.trim())
    .filter(Boolean)
    .join(" ");
}

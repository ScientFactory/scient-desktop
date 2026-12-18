// SCIENT-OWNED: a dictation of any length goes to engines that take one clip per request. The
// recording is cut where Recordings cuts its live captions (the first pause after 10 s, or at 30 s),
// so each piece stays far under the request size limit. A cut that found no pause repeats the last
// second in the next piece, and the words heard twice are dropped where the pieces meet.

import { CaptionWindows } from "../recordings/lessonCaptions";

/** Audio repeated after a cut that found no pause, so a word split there is heard whole. */
export const DICTATION_PIECE_OVERLAP_SECONDS = 1;
/** Matches the caption cutter's longest clip; a piece this long was cut without a pause. */
const FORCED_CUT_SECONDS = 30;
const FRAME_SECONDS = 0.02;
/** The most words one second of overlap can repeat. */
const MAX_REPEATED_WORDS = 8;
/** Shorter recordings hold no words, as the caption cutter assumes. */
const MIN_RECORDING_SECONDS = 0.5;

export type DictationPiece = {
  /** Sample offsets into the recording. */
  readonly start: number;
  readonly end: number;
  /** The piece repeats audio from the end of the previous one. */
  readonly overlaps: boolean;
};

function rms(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

/** Cuts a mono recording into pieces with speech; silent stretches send nothing. */
export function cutDictationPieces(
  samples: Float32Array,
  sampleRate: number,
): readonly DictationPiece[] {
  const clips: { start: number; end: number }[] = [];
  const windows = new CaptionWindows(sampleRate, (clip) =>
    clips.push({
      start: Math.round(clip.start * sampleRate),
      end: Math.round(clip.end * sampleRate),
    }),
  );
  const frame = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
  for (let offset = 0; offset < samples.length; offset += frame) {
    const chunk = samples.subarray(offset, Math.min(samples.length, offset + frame));
    windows.push(chunk, rms(chunk));
  }
  windows.cut();
  const overlap = Math.round(DICTATION_PIECE_OVERLAP_SECONDS * sampleRate);
  const forced = Math.round(FORCED_CUT_SECONDS * sampleRate);
  // Nothing crossed the speech level, as with a quiet microphone: send it all, in fixed pieces,
  // and let the engine decide whether anyone spoke.
  if (clips.length === 0 && samples.length >= sampleRate * MIN_RECORDING_SECONDS) {
    for (let start = 0; start < samples.length; start += forced) {
      clips.push({ start, end: Math.min(samples.length, start + forced) });
    }
  }
  return clips.map((clip, index) => {
    const previous = clips[index - 1];
    const overlaps =
      previous !== undefined &&
      previous.end === clip.start &&
      previous.end - previous.start >= forced;
    return {
      start: overlaps ? Math.max(previous.start, clip.start - overlap) : clip.start,
      end: clip.end,
      overlaps,
    };
  });
}

const normalize = (word: string) => word.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Where `next` repeats the end of `previous`. The repeat is kept from `next`, whose punctuation
 * runs on into its own words; a fragment the cut left at either edge is dropped.
 */
function repeatedWords(previous: readonly string[], next: readonly string[]) {
  const before = previous.map(normalize);
  const after = next.map(normalize);
  let best: { readonly dropPrevious: number; readonly dropNext: number } | null = null;
  let bestLength = 0;
  // The cut may split a word, leaving a fragment at the end of one piece or the start of the next.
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
        const tail = before.slice(before.length - trailing - length, before.length - trailing);
        const head = after.slice(leading, leading + length);
        if (tail.every((word, index) => word.length > 0 && word === head[index])) {
          best = { dropPrevious: trailing + length, dropNext: leading };
          bestLength = length;
          break;
        }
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

/** Transcribes pieces a few at a time, keeping their order. */
export async function transcribeDictationPieces(
  pieces: readonly DictationPiece[],
  transcribe: (piece: DictationPiece, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  concurrency = 3,
): Promise<string> {
  const texts: string[] = Array.from({ length: pieces.length }, () => "");
  // One failed piece fails the dictation, so the others stop instead of spending requests.
  const failed = new AbortController();
  const pieceSignal = AbortSignal.any([signal, failed.signal]);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < pieces.length) {
      const index = nextIndex;
      nextIndex += 1;
      pieceSignal.throwIfAborted();
      try {
        texts[index] = await transcribe(pieces[index]!, pieceSignal);
      } catch (error) {
        failed.abort(error);
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pieces.length) }, () => worker()));
  return joinDictationPieces(
    pieces.map((piece, index) => ({ text: texts[index] ?? "", overlaps: piece.overlaps })),
  );
}

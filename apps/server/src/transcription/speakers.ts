import type { Segment } from "./ledger.ts";
import { sampleRate } from "./windows.ts";

export type KnownSpeakers = {
  readonly voices: readonly { readonly speaker: string; readonly pcm: Float32Array }[];
  /** The first unused number for a "Speaker N" label. */
  readonly nextNumber: number;
};

type Clip = { readonly id: string; readonly start: number; readonly end: number };
type Voice = {
  readonly speaker: string;
  readonly clips: readonly Clip[];
  readonly seconds: number;
};
type Spoken = Pick<Segment, "id" | "start" | "end" | "speaker" | "windowId">;

const minimumClipSeconds = 0.6;
const minimumVoiceSeconds = 1;
const voiceSeconds = 10;
const maximumVoices = 16;
const gapSamples = 0.3 * sampleRate;

/**
 * The stretches that best show each voice: its longest turns nobody talks over. Several short turns
 * add up, so someone who only answers briefly is still recognized in the next window.
 */
export function chooseVoices(segments: readonly Spoken[]): Voice[] {
  const windows = Map.groupBy(segments, (segment) => segment.windowId);
  const turns = new Map<string, Clip[]>();
  for (const segment of segments) {
    if (!segment.speaker || segment.end - segment.start < minimumClipSeconds) continue;
    const overlapped = windows
      .get(segment.windowId)
      ?.some(
        (other) =>
          other.speaker !== segment.speaker &&
          other.start < segment.end &&
          other.end > segment.start,
      );
    if (overlapped) continue;
    const clips = turns.get(segment.speaker) ?? [];
    clips.push(segment);
    turns.set(segment.speaker, clips);
  }
  return [...turns].map(([speaker, clips]) => {
    let left = voiceSeconds;
    const chosen: Clip[] = [];
    for (const { id, start, end } of clips.toSorted(
      (a, b) => b.end - b.start - (a.end - a.start),
    )) {
      if (left <= 0) break;
      const length = Math.min(left, end - start);
      chosen.push({ id, start, end: start + length });
      left -= length;
    }
    return { speaker, clips: chosen, seconds: voiceSeconds - left };
  });
}

export function nextSpeakerNumber(segments: readonly Pick<Segment, "speaker">[]) {
  return segments.reduce((next, { speaker }) => {
    const number = /^Speaker (\d{1,4})$/u.exec(speaker ?? "")?.[1];
    return number === undefined ? next : Math.max(next, Number(number) + 1);
  }, 1);
}

/** Remembers how each speaker sounds between windows. A resumed job rereads that from the source. */
export async function openVoiceMemory(
  committed: readonly Segment[],
  decode: () => AsyncIterable<Float32Array>,
  /** Where the decoded audio starts in the source, in seconds. */
  offset: number,
) {
  let heard: readonly Segment[] = committed;
  let voices = chooseVoices(heard);
  let clipPcm = new Map<string, Float32Array>();
  const samples = (seconds: number) => Math.round(seconds * sampleRate);

  const missing = voices.flatMap(({ clips }) => clips);
  if (missing.length) {
    const end = Math.max(...missing.map((clip) => samples(clip.end - offset)));
    for (const clip of missing)
      clipPcm.set(clip.id, new Float32Array(samples(clip.end - clip.start)));
    let position = 0;
    for await (const frame of decode()) {
      for (const clip of missing) {
        const pcm = clipPcm.get(clip.id)!;
        const start = samples(clip.start - offset);
        const from = Math.max(position, start);
        const to = Math.min(position + frame.length, start + pcm.length);
        if (from < to) pcm.set(frame.subarray(from - position, to - position), from - start);
      }
      position += frame.length;
      if (position >= end) break;
    }
  }

  return {
    hear(segments: readonly Segment[], pcm: Float32Array, windowStart: number) {
      heard = [...heard, ...segments];
      voices = chooseVoices(heard);
      const kept = new Map<string, Float32Array>();
      for (const clip of voices.flatMap(({ clips }) => clips)) {
        const start = samples(clip.start - windowStart);
        kept.set(
          clip.id,
          clipPcm.get(clip.id)?.subarray(0, samples(clip.end - clip.start)) ??
            // Copied, so the rest of the window's audio is not kept alive.
            pcm.slice(Math.max(0, start), start + samples(clip.end - clip.start)),
        );
      }
      clipPcm = kept;
    },
    known(): KnownSpeakers {
      return {
        nextNumber: nextSpeakerNumber(heard),
        voices: voices
          .filter(({ seconds }) => seconds >= minimumVoiceSeconds)
          .toSorted((a, b) => b.seconds - a.seconds)
          .slice(0, maximumVoices)
          .map(({ speaker, clips }) => {
            const parts = clips.map(({ id }) => clipPcm.get(id)!);
            const pcm = new Float32Array(
              parts.reduce((size, part) => size + part.length + gapSamples, -gapSamples),
            );
            let position = 0;
            for (const part of parts) {
              pcm.set(part, position);
              position += part.length + gapSamples;
            }
            return { speaker, pcm };
          }),
      };
    },
  };
}

export type VoiceMemory = Awaited<ReturnType<typeof openVoiceMemory>>;

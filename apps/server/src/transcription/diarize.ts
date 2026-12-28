import type { SpeakerFinder } from "../speech/SpeechService.ts";
import type { Job } from "./job.ts";
import { decodePcm } from "./media.ts";
import type { SpeakerTurn } from "./speakerAssignment.ts";
import { sampleRate } from "./windows.ts";

/** Fed in 30 s pieces: Nemotron's memory stays flat, where one whole-file run grew to 1.5 GB. */
const chunkSamples = 30 * sampleRate;

/**
 * Who spoke when in the job's own audio, in source seconds: the same timeline as its segments.
 * `progress` gets the share of the recording heard so far.
 */
export async function findSpeakerTurns(
  job: Job,
  finder: SpeakerFinder,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  options: { readonly duration?: number; readonly speakers?: number } = {},
): Promise<SpeakerTurn[]> {
  const offset = Math.round((job.settings.rangeStart ?? 0) * sampleRate) / sampleRate;
  const end = job.settings.rangeEnd ?? (options.duration ? offset + options.duration : undefined);
  const length = end === undefined ? undefined : Math.max(0, end - offset);
  await finder.beginSpeakers(options.speakers);
  const chunk = new Float32Array(chunkSamples);
  let filled = 0;
  let heard = 0;
  const send = async () => {
    // A copy: the worker keeps pyannote's chunks until the end of the recording.
    await finder.feedSpeakers(chunk.slice(0, filled));
    heard += filled;
    filled = 0;
    if (length) progress(Math.min(1, heard / sampleRate / length));
  };
  for await (const frame of decodePcm(
    job.settings.ffmpeg,
    job.source,
    signal,
    offset,
    job.settings.rangeEnd,
    job.settings.standaloneMedia,
  )) {
    for (let at = 0; at < frame.length;) {
      const taken = Math.min(frame.length - at, chunkSamples - filled);
      chunk.set(frame.subarray(at, at + taken), filled);
      filled += taken;
      at += taken;
      if (filled === chunkSamples) await send();
    }
  }
  if (filled) await send();
  signal.throwIfAborted();
  const turns = await finder.flushSpeakers();
  return turns
    .filter((turn) => turn.end > turn.start)
    .map((turn) => ({ speaker: turn.speaker, start: offset + turn.start, end: offset + turn.end }));
}

/** Automatic picks Nemotron unless the person expects more voices than its 8. */
export function chooseSpeakerEngine(
  setting: "auto" | "nemotron" | "pyannote" | undefined,
  available: readonly ("nemotron" | "pyannote")[],
  speakers: number | undefined,
  nemotronMaxSpeakers: number,
): "nemotron" | "pyannote" | undefined {
  if (setting === "nemotron" || setting === "pyannote")
    return available.includes(setting) ? setting : undefined;
  const preferred =
    speakers !== undefined && speakers > nemotronMaxSpeakers ? "pyannote" : "nemotron";
  return available.includes(preferred) ? preferred : available[0];
}

import { PODCAST_MP3_KBPS } from "./podcastModels";
import { loadMp3Encoder } from "./mp3Encoder";
import { MAX_PODCAST_AUDIO_BYTES } from "@t3tools/contracts/project";
import {
  isPodcastScriptError,
  parsePodcastDialogue,
  splitPodcastPassages,
  type PodcastSpeaker,
} from "@t3tools/shared/podcastDialogue";

type Section = { text: string; speaker: PodcastSpeaker };
type Synthesize = (text: string, speaker: PodcastSpeaker) => Promise<ArrayBuffer>;

const ENCODE_SLICE_MS = 8;

async function narrationEncoder() {
  const Mp3Encoder = await loadMp3Encoder();
  const encoder = new Mp3Encoder(1, 24000, PODCAST_MP3_KBPS);
  const ctx = new OfflineAudioContext(1, 1, 24000);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const append = (chunk: Uint8Array) => {
    size += chunk.length;
    if (size > MAX_PODCAST_AUDIO_BYTES)
      throw new Error("Narration exceeds the project's audio size limit.");
    if (chunk.length) chunks.push(Uint8Array.from(chunk));
  };
  const encode = async (data: ArrayBuffer, signal: AbortSignal) => {
    const decoded = await ctx.decodeAudioData(data);
    signal.throwIfAborted();
    let sliceStart = performance.now();
    const channel = decoded.getChannelData(0);
    // Live calls can deliver several seconds of silence on either side of a passage.
    const audible = (sample: number) => Math.abs(sample) > 0.003;
    const first = channel.findIndex(audible);
    if (first === -1) throw new Error("The narration engine returned silent audio.");
    const padding = Math.round(decoded.sampleRate * 0.12);
    let last = channel.length - 1;
    while (last > first && !audible(channel[last]!)) last--;
    const end = Math.min(channel.length, last + padding + 1);
    for (let n = Math.max(0, first - padding); n < end; n += 1152) {
      append(
        encoder.encodeBuffer(
          Int16Array.from(channel.subarray(n, Math.min(end, n + 1152)), (x) =>
            Math.round(Math.max(-1, Math.min(1, x)) * 32767),
          ),
        ),
      );
      // LAME is synchronous. Give the desktop renderer time for input and paint between frames.
      if (performance.now() - sliceStart >= ENCODE_SLICE_MS) {
        await scheduler.yield();
        signal.throwIfAborted();
        sliceStart = performance.now();
      }
    }
  };
  return {
    encode,
    finish: async (script: string) => {
      append(encoder.flush());
      return {
        stage: "complete" as const,
        script,
        mp3: new Uint8Array(await new Blob(chunks).arrayBuffer()),
      };
    },
  };
}

// A draft can be replaced during a provider retry. Only reuse audio whose text and speaker
// still match the final script. Store encoded frames so memory scales with the MP3 size.
export async function createNarrationTrack(maxPassageLength?: number) {
  let encoder = await narrationEncoder();
  const spoken: Section[] = [];
  return {
    async update(
      script: string,
      dual: boolean,
      final: boolean,
      signal: AbortSignal,
      progress: (current: number, total: number) => void,
      synthesize: Synthesize,
      byLine = true,
    ) {
      signal.throwIfAborted();
      const stable = final ? script : script.slice(0, script.lastIndexOf("\n") + 1);
      let sections: Section[];
      try {
        sections = splitPodcastPassages(stable, dual, !final, byLine, maxPassageLength);
      } catch (error) {
        if (!final && isPodcastScriptError(error)) return;
        throw error;
      }
      if (final && !sections.length) throw new Error("The script is empty.");
      if (
        spoken.some(
          (section, i) =>
            section.text !== sections[i]?.text || section.speaker !== sections[i]?.speaker,
        )
      ) {
        encoder = await narrationEncoder();
        spoken.length = 0;
      }
      if (sections.length) progress(spoken.length, sections.length);
      for (let i = spoken.length; i < sections.length; i++) {
        const section = sections[i]!;
        signal.throwIfAborted();
        const audio = await synthesize(section.text, section.speaker);
        signal.throwIfAborted();
        await encoder.encode(audio, signal);
        spoken.push(section);
        progress(spoken.length, sections.length);
      }
    },
    finish: (script: string) => encoder.finish(script),
  };
}

export async function renderNarration(
  script: string,
  dual: boolean,
  signal: AbortSignal,
  progress: (current: number, total: number) => void,
  synthesize: Synthesize,
  continuation?: {
    remainder: Promise<string>;
    onOpeningProgress: (current: number) => void;
    onPreview?: (audio: ArrayBuffer) => void;
  },
  maxPassageLength?: number,
) {
  const track = await createNarrationTrack(maxPassageLength);
  if (continuation) {
    if (dual) parsePodcastDialogue(script, false);
    const preview = continuation.onPreview ? await narrationEncoder() : undefined;
    await track.update(
      script + "\n",
      dual,
      false,
      signal,
      continuation.onOpeningProgress,
      async (text, speaker) => {
        const audio = await synthesize(text, speaker);
        if (preview) await preview.encode(audio.slice(0), signal);
        return audio;
      },
    );
    if (preview) {
      const encoded = await preview.finish(script);
      if (encoded.mp3.byteLength) continuation.onPreview?.(encoded.mp3.buffer);
    }
    const remainder = await continuation.remainder;
    if (dual) parsePodcastDialogue(remainder, false);
    const complete = script + "\n\n" + remainder;
    await track.update(complete, dual, true, signal, progress, synthesize);
    return track.finish(complete);
  }
  await track.update(script, dual, true, signal, progress, synthesize, false);
  return track.finish(script);
}

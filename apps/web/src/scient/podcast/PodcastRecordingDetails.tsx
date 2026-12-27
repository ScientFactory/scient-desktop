import {
  DESKTOP_PODCAST_NARRATOR_NAMES,
  DesktopPodcastNarrator,
} from "@t3tools/contracts/scient/chatGptDictation";
import { PHONON_VOICE_CATALOGUE } from "@t3tools/contracts/scient/phononVoiceCatalogue";
import { DESKTOP_PODCAST_VOICES } from "@t3tools/shared/desktopPodcastVoices";
import { PODCAST_VOICES, type PodcastVoice } from "@t3tools/shared/podcastDocument";
import {
  PODCAST_RECORDING_PROBE_BYTES,
  readPodcastRecording,
} from "@t3tools/shared/podcastRecording";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { type ReactNode, useState } from "react";
import { useRecordingRead } from "../recordings/useRecordingRead";

const isDesktopEngine = Schema.is(DesktopPodcastNarrator);
const engineNames: Readonly<Record<string, string>> = {
  ...DESKTOP_PODCAST_NARRATOR_NAMES,
  kokoro: "Kokoro",
  phonon: "Phonon",
  grok: "Grok",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  xai: "xAI",
};

function voiceName(engine: string, voice: string) {
  if (engine === "phonon") return PHONON_VOICE_CATALOGUE.find(([id]) => id === voice)?.[1] ?? voice;
  if (engine === "kokoro" && Object.hasOwn(PODCAST_VOICES, voice))
    return PODCAST_VOICES[voice as PodcastVoice];
  if (isDesktopEngine(engine) && Object.hasOwn(DESKTOP_PODCAST_VOICES[engine], voice))
    return DESKTOP_PODCAST_VOICES[engine][voice];
  return voice;
}

async function readRecording(src: string, signal: AbortSignal) {
  const response = await fetch(src, {
    signal,
    cache: "no-store",
    headers: { Range: `bytes=0-${PODCAST_RECORDING_PROBE_BYTES - 1}` },
  });
  const end = Number(/^bytes 0-(\d+)\/\d+$/.exec(response.headers.get("Content-Range") ?? "")?.[1]);
  if (response.status !== 206 || !(end < PODCAST_RECORDING_PROBE_BYTES) || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    return;
  }
  const bytes = new Uint8Array(end + 1);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > bytes.byteLength) return;
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  if (offset === bytes.byteLength) return readPodcastRecording(bytes)?.recording;
}

export function PodcastRecordingDetails({ children }: { children: ReactNode }) {
  const gt = useGT();
  const [src, setSrc] = useState("");
  const { data } = useRecordingRead(src, (signal) => readRecording(src, signal));
  return (
    <div
      className="grid gap-2"
      onLoadStartCapture={(event) => {
        if (event.target instanceof HTMLAudioElement) setSrc("");
      }}
      onLoadedMetadataCapture={(event) => {
        if (event.target instanceof HTMLAudioElement) setSrc(event.target.currentSrc);
      }}
    >
      {children}
      {data && (
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <div className="flex gap-1.5">
            <dt>{gt`Narration`}</dt>
            <dd className="text-foreground" dir="ltr">
              {Object.hasOwn(engineNames, data.engine) ? engineNames[data.engine] : data.engine}
              {data.model && <> · {data.model}</>}
            </dd>
          </div>
          {data.voices.map((voice, index) => {
            const speaker = index === 0 ? "first" : "second";
            return (
              <div key={speaker} className="flex gap-1.5">
                <dt>{speaker === "first" ? gt`Speaker 1 voice` : gt`Speaker 2 voice`}</dt>
                <dd className="text-foreground" dir="ltr">
                  {voiceName(data.engine, voice)}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </div>
  );
}

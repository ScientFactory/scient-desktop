import type { ClientSettings, PodcastLanguage } from "@t3tools/contracts";

import type { PodcastVoice } from "@t3tools/shared/podcastDocument";
export {
  PODCAST_MP3_KBPS,
  PODCAST_VOICES,
  type PodcastVoice,
} from "@t3tools/shared/podcastDocument";

export type PodcastRequest = {
  speech: ClientSettings["podcastSpeechModel"];
  language: PodcastLanguage;
  voice: PodcastVoice;
  secondVoice?: PodcastVoice;
  input: { script: string; continued?: true };
};

export type PodcastWorkerRequest = PodcastRequest | { append: string };

export type PodcastWorkerMessage =
  | { stage: "voice-download" }
  | { stage: "narrating"; current: number; total?: number }
  | { stage: "failed"; error: string; invalidScript?: boolean }
  | { stage: "complete"; script: string; mp3: Uint8Array<ArrayBuffer> };

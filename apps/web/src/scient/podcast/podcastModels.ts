import type { ClientSettings } from "@t3tools/contracts";

export const PODCAST_MP3_KBPS = 96;

export const PODCAST_VOICES = {
  af_heart: "Heart",
  am_adam: "Adam",
  af_bella: "Bella",
  am_michael: "Michael",
  bf_emma: "Emma",
  bm_george: "George",
} as const;

export type PodcastVoice = keyof typeof PODCAST_VOICES;

export type PodcastRequest = {
  speech: ClientSettings["podcastSpeechModel"];
  voice: PodcastVoice;
  secondVoice?: PodcastVoice;
  input: { script: string };
};

export type PodcastWorkerMessage =
  | { stage: "voice-download" }
  | { stage: "narrating"; current: number; total: number }
  | { stage: "failed"; error: string; invalidScript?: boolean }
  | { stage: "complete"; script: string; mp3: Uint8Array<ArrayBuffer> };

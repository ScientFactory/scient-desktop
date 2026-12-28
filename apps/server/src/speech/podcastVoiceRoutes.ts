import type { PhononPodcastVoice } from "@t3tools/contracts/scient/chatGptDictation";

export const PODCAST_SPEECH_ROUTES = {
  openai: { model: "gpt-realtime-2.1-mini", voices: { first: "marin", second: "cedar" } },
  openrouter: {
    model: "mistralai/voxtral-mini-tts-2603",
    voices: { first: "en_paul_neutral", second: "gb_jane_neutral" },
  },
  xai: { voices: { first: "eve", second: "rex" } },
  grok: { model: "xai-oauth/grok-tts", voices: { first: "eve", second: "rex" } },
  phonon: { model: "phonon-31m", voices: { first: "maeve", second: "trevor" } },
} as const;

export type PodcastSpeaker = keyof typeof PODCAST_SPEECH_ROUTES.phonon.voices;

export function phononPodcastVoice(speaker: PodcastSpeaker, selected?: PhononPodcastVoice) {
  return selected ?? PODCAST_SPEECH_ROUTES.phonon.voices[speaker];
}

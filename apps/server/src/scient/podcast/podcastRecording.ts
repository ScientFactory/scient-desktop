import {
  DesktopPodcastNarrator,
  PhononPodcastVoice,
} from "@t3tools/contracts/scient/chatGptDictation";
import type { DesktopPodcastRecording, PodcastNarrationEngine } from "@t3tools/contracts/project";
import { DESKTOP_PODCAST_VOICES } from "@t3tools/shared/desktopPodcastVoices";
import { PODCAST_VOICES } from "@t3tools/shared/podcastDocument";
import type { PodcastRecording } from "@t3tools/shared/podcastRecording";
import * as Schema from "effect/Schema";
import {
  PODCAST_SPEECH_ROUTES,
  phononPodcastVoice,
  type PodcastSpeaker,
} from "../../speech/podcastVoiceRoutes.ts";

export function podcastSpeakerRoute(narrator: PodcastNarrationEngine, speaker: PodcastSpeaker) {
  const mapped = narrator.reverseVoices ? (speaker === "first" ? "second" : "first") : speaker;
  // An explicit Phonon voice is attached to the original script speaker.
  const voice = speaker === "first" ? narrator.phononVoice : narrator.secondPhononVoice;
  return { speaker: mapped, ...(voice ? { phononVoice: voice } : {}) } as const;
}

const isDesktopEngine = Schema.is(DesktopPodcastNarrator);
const isPhononVoice = Schema.is(PhononPodcastVoice);
const desktopModels = {
  chatterbox: "chatterbox-multilingual",
  supertonic: "supertonic-3",
  pocket: "pocket-tts-onnx",
  kitten: "kitten-tts-nano-0.8-int8",
} as const;

export function podcastRecording(
  narrator: PodcastNarrationEngine | typeof DesktopPodcastRecording.Type,
): PodcastRecording | undefined {
  if (narrator.provider === "desktop") {
    const { engineId, voices, dual } = narrator;
    if (voices.length !== (dual ? 2 : 1)) return;
    if (engineId === "phonon" && voices.every(isPhononVoice))
      return { engine: "phonon", model: PODCAST_SPEECH_ROUTES.phonon.model, voices };
    if (
      (engineId === "q4" || engineId === "q8" || engineId === "fp32") &&
      voices.every((voice) => Object.hasOwn(PODCAST_VOICES, voice))
    )
      return { engine: "kokoro", model: `kokoro-${engineId}`, voices };
    if (
      isDesktopEngine(engineId) &&
      voices.every((voice) => Object.hasOwn(DESKTOP_PODCAST_VOICES[engineId], voice))
    )
      return { engine: engineId, model: desktopModels[engineId], voices };
    // Older clients can still publish audio with no recognizable recording details.
    return;
  }

  const provider = narrator.provider;
  const route = PODCAST_SPEECH_ROUTES[provider];
  const speakers: readonly PodcastSpeaker[] = narrator.dual ? ["first", "second"] : ["first"];
  const voices = speakers.map((speaker) => {
    const mapped = podcastSpeakerRoute(narrator, speaker);
    return provider === "phonon"
      ? phononPodcastVoice(mapped.speaker, mapped.phononVoice)
      : route.voices[mapped.speaker];
  });
  return { engine: provider, ...("model" in route ? { model: route.model } : {}), voices };
}

import {
  DesktopPodcastNarrator,
  supportsPodcastLanguage,
  type PodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";

export const DESKTOP_PODCAST_VOICES: Record<DesktopPodcastNarrator, Record<string, string>> = {
  pocket: { alba: "Alba", michael: "Michael", anna: "Anna", liat: "Liat", omer: "Omer" },
  supertonic: {
    F1: "F1",
    M1: "M1",
    F2: "F2",
    F3: "F3",
    F4: "F4",
    F5: "F5",
    M2: "M2",
    M3: "M3",
    M4: "M4",
    M5: "M5",
  },
  chatterbox: { first: "Voice A", second: "Voice B" },
  kitten: {
    Bella: "Bella",
    Jasper: "Jasper",
    Luna: "Luna",
    Bruno: "Bruno",
    Rosie: "Rosie",
    Hugo: "Hugo",
    Kiki: "Kiki",
    Leo: "Leo",
  },
};

export const DEFAULT_DESKTOP_PODCAST_VOICES: Record<DesktopPodcastNarrator, readonly string[]> = {
  pocket: ["alba", "michael", "liat", "omer"],
  supertonic: ["F1", "M1"],
  chatterbox: ["first", "second"],
  kitten: ["Bella", "Jasper"],
};

export function pocketVoiceLanguage(voice: string): "en" | "he" {
  return voice === "liat" || voice === "omer" ? "he" : "en";
}

export function desktopVoiceSupportsLanguage(
  model: DesktopPodcastNarrator,
  voice: string,
  language: PodcastLanguage,
) {
  return (
    Object.hasOwn(DESKTOP_PODCAST_VOICES[model], voice) &&
    supportsPodcastLanguage(model, language) &&
    (model !== "pocket" || pocketVoiceLanguage(voice) === language)
  );
}

export type DesktopPodcastVoiceSelection = {
  model: DesktopPodcastNarrator;
  first: string;
  second?: string;
};

export function readDesktopPodcastVoices(
  value: unknown,
  language: PodcastLanguage,
): DesktopPodcastVoiceSelection | undefined {
  if (typeof value !== "object" || value === null || !("model" in value) || !("first" in value)) {
    return;
  }
  const model = DesktopPodcastNarrator.literals.find((id) => id === value.model);
  const { first } = value;
  if (
    !model ||
    typeof first !== "string" ||
    !desktopVoiceSupportsLanguage(model, first, language)
  ) {
    return;
  }
  const second = "second" in value ? value.second : undefined;
  return {
    model,
    first,
    ...(typeof second === "string" &&
    second !== first &&
    desktopVoiceSupportsLanguage(model, second, language)
      ? { second }
      : {}),
  };
}

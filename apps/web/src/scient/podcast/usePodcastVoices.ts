import * as Schema from "effect/Schema";

import {
  DEFAULT_PHONON_PODCAST_VOICES,
  type DesktopPodcastNarrator,
  type PodcastLanguage,
  type PhononPodcastVoice,
} from "@t3tools/contracts/scient/chatGptDictation";
import { PHONON_VOICE_CATALOGUE } from "@t3tools/contracts/scient/phononVoiceCatalogue";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { compareSemverVersions } from "@t3tools/shared/semver";
import {
  DEFAULT_DESKTOP_PODCAST_VOICES,
  DESKTOP_PODCAST_VOICES,
  desktopVoiceSupportsLanguage,
  pocketVoiceLanguage,
} from "@t3tools/shared/desktopPodcastVoices";
import { useGT } from "gt-react";
import {
  DEFAULT_PODCAST_VOICES,
  PODCAST_VOICES,
  type PodcastVoice,
} from "@t3tools/shared/podcastDocument";
import { readLocalStorageValue, useLocalStorage } from "~/hooks/useLocalStorage";
import { useEnvironmentProviders } from "~/state/environments";
import { useInstalledPhononVoices } from "./PodcastSpeechModelSetup";

const podcastVoiceIds = Object.keys(PODCAST_VOICES) as PodcastVoice[];
export const PHONON_VOICES = Object.fromEntries(
  PHONON_VOICE_CATALOGUE.map(([id, name]) => [id, name]),
) as Record<PhononPodcastVoice, string>;
const phononVoiceIds = PHONON_VOICE_CATALOGUE.map(([id]) => id);
const voiceDescriptionSchema = Schema.Record(Schema.String, Schema.String);

export function usePhononProvider(environmentId: EnvironmentId | null | undefined) {
  const providers = useEnvironmentProviders();
  return environmentId
    ? providers.get(environmentId)?.find((provider) => {
        const version =
          provider.installedVersion === undefined ? provider.version : provider.installedVersion;
        return (
          provider.driver === "scient" &&
          provider.enabled &&
          provider.installed &&
          version &&
          compareSemverVersions(version, "0.2.0") >= 0
        );
      })
    : undefined;
}

function useAgentPhononVoices(
  environmentId: EnvironmentId | null | undefined,
): readonly PhononPodcastVoice[] {
  return usePhononProvider(environmentId) ? DEFAULT_PHONON_PODCAST_VOICES : [];
}

export function usePhononCatalogue(environmentId: EnvironmentId | null | undefined) {
  const nativeVoices = useAgentPhononVoices(environmentId);
  const downloaded = useInstalledPhononVoices();
  return [...new Set([...nativeVoices, ...downloaded])];
}

const voiceListSchema = <T extends string>(ids: readonly T[]) => Schema.Array(Schema.Literals(ids));

function useEnabledVoices<T extends string>(
  key: string,
  ids: readonly T[],
  defaults: readonly T[],
  available: readonly T[] = ids,
) {
  const [saved, setSaved] = useLocalStorage(key, defaults, voiceListSchema(ids));
  const savedAvailable = [...new Set(saved)].filter((voice) => available.includes(voice));
  const voices =
    savedAvailable.length >= 2 ? savedAvailable : [...new Set([...savedAvailable, ...defaults])];
  return [voices, setSaved] as const;
}

export function usePodcastVoices() {
  return useEnabledVoices(
    "scient.podcasts.enabled-voices",
    podcastVoiceIds,
    DEFAULT_PODCAST_VOICES,
  );
}

export function usePhononVoices(available: readonly PhononPodcastVoice[]) {
  return useEnabledVoices(
    "scient.podcasts.phonon.enabled-voices",
    phononVoiceIds,
    DEFAULT_PHONON_PODCAST_VOICES,
    available,
  );
}

const desktopVoicesKey = (model: DesktopPodcastNarrator) =>
  `scient.podcasts.${model}.enabled-voices`;
const desktopVoicesSchema = Schema.Array(Schema.String);

function enabledDesktopPodcastVoices(model: DesktopPodcastNarrator, saved: readonly string[]) {
  const names = DESKTOP_PODCAST_VOICES[model];
  const defaults = DEFAULT_DESKTOP_PODCAST_VOICES[model];
  const voices = [...new Set(saved)].filter((voice) => Object.hasOwn(names, voice));
  if (model === "pocket") {
    if (!voices.some((voice) => pocketVoiceLanguage(voice) === "en")) voices.push("alba");
    if (!voices.some((voice) => pocketVoiceLanguage(voice) === "he")) voices.push("liat");
  } else if (!voices.length) {
    voices.push(...defaults);
  }
  return voices;
}

export function useDesktopPodcastVoices(model: DesktopPodcastNarrator) {
  const [saved, setSaved] = useLocalStorage(
    desktopVoicesKey(model),
    DEFAULT_DESKTOP_PODCAST_VOICES[model],
    desktopVoicesSchema,
  );
  return [enabledDesktopPodcastVoices(model, saved), setSaved] as const;
}

export function desktopPodcastVoiceOptions(
  model: DesktopPodcastNarrator,
  language: PodcastLanguage,
  enabled: readonly string[] = enabledDesktopPodcastVoices(
    model,
    readLocalStorageValue(
      desktopVoicesKey(model),
      DEFAULT_DESKTOP_PODCAST_VOICES[model],
      desktopVoicesSchema,
    ),
  ),
) {
  return enabled.filter((voice) => desktopVoiceSupportsLanguage(model, voice, language));
}

export function choosePodcastVoices(
  available: readonly string[],
  preferredFirst: string | undefined,
  preferredSecond: string | undefined,
) {
  const firstVoice =
    preferredFirst && available.includes(preferredFirst) ? preferredFirst : available[0];
  const secondVoice =
    preferredSecond && preferredSecond !== firstVoice && available.includes(preferredSecond)
      ? preferredSecond
      : available.find((voice) => voice !== firstVoice);
  return { firstVoice, secondVoice };
}

export type PodcastVoiceEngine = "phonon" | "kokoro" | DesktopPodcastNarrator;

export function usePodcastVoiceDescriptions(engine: PodcastVoiceEngine) {
  const gt = useGT();
  const [saved, setSaved] = useLocalStorage(
    `scient.podcasts.${engine}.voice-descriptions`,
    {},
    voiceDescriptionSchema,
  );
  const descriptions: Readonly<Record<string, string>> =
    engine === "phonon"
      ? {
          maeve: gt`Bright British`,
          hugh: gt`Soft British`,
          harper: gt`Confident American`,
          trevor: gt`Resonant American`,
          ...saved,
        }
      : saved;
  const setDescription = (voice: string, value: string) =>
    setSaved((current) => ({ ...current, [voice]: value }));
  return [descriptions, setDescription] as const;
}

import { Array as arraySchema, Literals as literalsSchema } from "effect/Schema";
import type { PhononPodcastVoice } from "@t3tools/contracts";
import {
  DEFAULT_PODCAST_VOICES,
  PODCAST_VOICES,
  type PodcastVoice,
} from "@t3tools/shared/podcastDocument";
import { useLocalStorage } from "~/hooks/useLocalStorage";

const podcastVoiceIds = Object.keys(PODCAST_VOICES) as PodcastVoice[];
export const PHONON_VOICES = {
  maeve: "Maeve",
  hugh: "Hugh",
  harper: "Harper",
  trevor: "Trevor",
} satisfies Record<PhononPodcastVoice, string>;
const phononVoiceIds = Object.keys(PHONON_VOICES) as PhononPodcastVoice[];

function useEnabledVoices<T extends string>(
  key: string,
  ids: readonly T[],
  defaults: readonly T[],
) {
  const [saved, setSaved] = useLocalStorage(key, defaults, arraySchema(literalsSchema(ids)));
  const voices = [...new Set(saved)];
  return [voices.length >= 2 ? voices : defaults, setSaved] as const;
}

export function usePodcastVoices() {
  return useEnabledVoices(
    "scient.podcasts.enabled-voices",
    podcastVoiceIds,
    DEFAULT_PODCAST_VOICES,
  );
}

export function usePhononVoices() {
  return useEnabledVoices("scient.podcasts.phonon.enabled-voices", phononVoiceIds, phononVoiceIds);
}

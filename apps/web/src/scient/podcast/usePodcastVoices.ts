import { Array as arraySchema, Literals as literalsSchema } from "effect/Schema";
import type { PhononPodcastVoice } from "@t3tools/contracts";
import { useLocalStorage } from "~/hooks/useLocalStorage";

export const PHONON_VOICES = {
  maeve: "Maeve",
  hugh: "Hugh",
  harper: "Harper",
  trevor: "Trevor",
} satisfies Record<PhononPodcastVoice, string>;
const phononVoiceIds = Object.keys(PHONON_VOICES) as PhononPodcastVoice[];

export function usePhononVoices() {
  const [saved, setSaved] = useLocalStorage(
    "scient.podcasts.phonon.enabled-voices",
    phononVoiceIds,
    arraySchema(literalsSchema(phononVoiceIds)),
  );
  const voices = [...new Set(saved)];
  return [voices.length >= 2 ? voices : phononVoiceIds, setSaved] as const;
}

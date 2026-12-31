import type { ClientSettings } from "@t3tools/contracts/settings";
import type { VoiceDictationEngine } from "@t3tools/contracts/voice";

import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";

export type DictationEngine = VoiceDictationEngine | "apple";

type EngineSettings = Pick<ClientSettings, "voiceDictationEngine" | "voiceAppleSpeech">;

/** Apple Speech is saved beside `local`, so an older app reading these settings uses its local model. */
export const chosenDictationEngine = (settings: EngineSettings): DictationEngine =>
  settings.voiceDictationEngine === "local" && settings.voiceAppleSpeech
    ? "apple"
    : settings.voiceDictationEngine;

export const useDictationEngine = () => useClientSettings(chosenDictationEngine);

/** The only writer of the dictation engine, since choosing one must also leave Apple Speech. */
export const chooseDictationEngine = (
  engine: DictationEngine,
  fields: Partial<Pick<ClientSettings, "voiceCatalogModelId" | "voiceCloudSelection">> = {},
) =>
  updateClientSettings({
    ...fields,
    voiceDictationEngine: engine === "apple" ? "local" : engine,
    ...(engine === "apple" || getClientSettings().voiceAppleSpeech
      ? { voiceAppleSpeech: engine === "apple" }
      : {}),
  });

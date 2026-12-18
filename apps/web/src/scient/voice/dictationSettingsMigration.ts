// SCIENT-OWNED: carries the dictation choice Scient saved before it adopted T3's audio grant.
// Runs once per device, after settings load; a grant chosen since then wins.
import { useAtomValue } from "@effect/atom-react";
import { selectEnvironmentSpeechModel } from "@t3tools/client-runtime/voice-input";
import type { ClientSettings, EnvironmentId, VoiceLanguagePreference } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect } from "react";

import {
  getClientSettings,
  updateClientSettings,
  useClientSettingsHydrated,
} from "../../hooks/useSettings";
import { preferredSpeechLanguages } from "../../speech/preferredSpeechLanguages";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import {
  type AudioDestination,
  chooseAudioDestination,
  hasAudioChoice,
} from "../../speech/voiceConsent";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { usePreparedConnection } from "../../state/session";
import { getVoiceBridge } from "./voiceClient";

const MIGRATED_KEY = "scient:voice-dictation-migrated:v1";
const HEBREW_TURBO = "vladkens/ivrit-whisper-large-v3-turbo-gguf";
const MULTILINGUAL_TURBO = "handy-computer/whisper-large-v3-turbo-gguf";

/** The catalog model that replaces a model picked in the app's first, built-in voice setup. */
export function legacyDictationCatalogModel(
  hasLegacySelection: boolean,
  language: VoiceLanguagePreference,
  preferred: readonly string[],
): string | null {
  if (!hasLegacySelection) return null;
  return language === "he" || (language === "auto" && preferred[0] === "he")
    ? HEBREW_TURBO
    : MULTILINGUAL_TURBO;
}

type SavedVoiceSettings = Pick<
  ClientSettings,
  | "voiceDictationEngine"
  | "voiceCatalogModelId"
  | "voiceCloudSelection"
  | "voiceLanguagePreference"
  | "voiceExtendedLanguagePreference"
  | "speechLanguage"
>;

export interface DictationSettingsMigration {
  /** Undefined keeps the current grant; null turns dictation off. */
  readonly destination?: AudioDestination | null;
  /** A local model to select on this computer's environment. */
  readonly localModelId?: string;
  readonly speechLanguage?: string;
}

export function planDictationSettingsMigration(input: {
  readonly settings: SavedVoiceSettings;
  readonly hasGrant: boolean;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly legacyModelId: string | null;
}): DictationSettingsMigration {
  const { settings } = input;
  const language = settings.voiceExtendedLanguagePreference ?? settings.voiceLanguagePreference;
  const speechLanguage =
    settings.speechLanguage === "auto" && language !== "auto" ? { speechLanguage: language } : {};
  const localModelId = settings.voiceCatalogModelId ?? input.legacyModelId;
  const localModel =
    localModelId && input.localEnvironmentId && settings.voiceDictationEngine !== "off"
      ? { localModelId }
      : {};
  if (input.hasGrant) return speechLanguage;
  switch (settings.voiceDictationEngine) {
    case "off":
      return { ...speechLanguage, destination: null };
    case "chatgpt":
      return input.primaryEnvironmentId
        ? {
            ...speechLanguage,
            destination: { kind: "chatgpt", environmentId: input.primaryEnvironmentId },
          }
        : speechLanguage;
    case "cloud":
      return settings.voiceCloudSelection
        ? {
            ...speechLanguage,
            destination: {
              kind: "engine",
              environmentId: settings.voiceCloudSelection.environmentId,
              engineId: settings.voiceCloudSelection.engineId,
            },
          }
        : speechLanguage;
    case "local":
      return input.localEnvironmentId
        ? {
            ...speechLanguage,
            ...localModel,
            destination: { kind: "environment", environmentId: input.localEnvironmentId },
          }
        : speechLanguage;
    case "auto":
      // The first mic press still chooses; a model picked earlier stays this computer's model.
      return { ...speechLanguage, ...localModel };
  }
}

function migrated(): boolean {
  try {
    return window.localStorage.getItem(MIGRATED_KEY) !== null;
  } catch {
    return true;
  }
}

function markMigrated() {
  try {
    window.localStorage.setItem(MIGRATED_KEY, "1");
  } catch {
    // Storage is unavailable; the next start tries again and keeps any grant made since.
  }
}

let running = false;

export function DictationSettingsMigration() {
  const hydrated = useClientSettingsHydrated();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prepared = Option.getOrNull(usePreparedConnection(localEnvironmentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-time move of saved voice settings into the audio grant once settings and this computer's environment load
  useEffect(() => {
    if (!hydrated || running || migrated()) return;
    // Wait for this computer's environment when it exists, so its model can be selected.
    if (localEnvironmentId !== null && prepared === null) return;
    running = true;
    void (async () => {
      const settings = getClientSettings();
      const legacy =
        settings.voiceCatalogModelId === null
          ? await getVoiceBridge()
              ?.hadLegacySelection?.()
              .catch(() => false)
          : false;
      const language = settings.voiceExtendedLanguagePreference ?? settings.voiceLanguagePreference;
      const plan = planDictationSettingsMigration({
        settings,
        hasGrant: hasAudioChoice(),
        localEnvironmentId,
        primaryEnvironmentId,
        legacyModelId: legacyDictationCatalogModel(
          Boolean(legacy),
          language,
          preferredSpeechLanguages(),
        ),
      });
      if (plan.destination !== undefined) chooseAudioDestination(plan.destination);
      if (plan.speechLanguage) {
        await updateClientSettings({ speechLanguage: plan.speechLanguage }).catch(() => undefined);
      }
      if (plan.localModelId && prepared) {
        await runEnvironmentSpeech(selectEnvironmentSpeechModel(prepared, plan.localModelId)).catch(
          () => undefined,
        );
      }
      markMigrated();
    })().finally(() => {
      running = false;
    });
  }, [hydrated, localEnvironmentId, primaryEnvironmentId, prepared]);
  return null;
}

// SCIENT-OWNED: carries the dictation choice Scient saved before it adopted T3's audio grant.
// Plans once per device, after settings load; a grant chosen since then wins. A step that could
// not finish is tried again on later starts; a model the person chooses ends the model step.
import { useAtomValue } from "@effect/atom-react";
import {
  getEnvironmentSpeechStatus,
  selectEnvironmentSpeechModel,
} from "@t3tools/client-runtime/voice-input";
import type { ClientSettings } from "@t3tools/contracts/settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VoiceLanguagePreference } from "@t3tools/contracts/voice";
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
const PENDING_KEY = "scient:voice-dictation-migration-pending:v1";
/** Set once the person chooses a speech model: the migration never selects one after that. */
const MODEL_CHOSEN_KEY = "scient:voice-dictation-model-chosen:v1";
/** Starts on which a model that cannot be selected is tried before it is left alone. */
const MODEL_ATTEMPTS = 5;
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

type MigrationStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What the migration reads and changes; the component supplies the app's own. */
export interface DictationMigrationIo {
  readonly storage: MigrationStorage | null;
  readonly settings: () => SavedVoiceSettings;
  readonly setSpeechLanguage: (language: string) => Promise<void>;
  readonly hasGrant: () => boolean;
  readonly chooseDestination: (destination: AudioDestination | null) => void;
  readonly hadLegacySelection: () => Promise<boolean>;
  readonly preferredLanguages: () => readonly string[];
  readonly localEnvironmentId: EnvironmentId | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  /** This computer's speech models, when it has an environment. */
  readonly localModels: {
    /** The selected model, or null when the environment has none. */
    readonly selected: () => Promise<string | null>;
    readonly select: (modelId: string) => Promise<void>;
  } | null;
}

/** Steps the migration planned but could not finish yet. */
type PendingSteps = {
  readonly speechLanguage?: string;
  readonly model?: {
    readonly id: string;
    /** The model selected before the first attempt; a different one later is the person's choice. */
    readonly before?: string | null;
    readonly attempts: number;
  };
};

function readPending(storage: MigrationStorage): PendingSteps | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(PENDING_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { speechLanguage, model } = value as Record<string, unknown>;
    const steps: { speechLanguage?: string; model?: NonNullable<PendingSteps["model"]> } = {};
    if (typeof speechLanguage === "string") steps.speechLanguage = speechLanguage;
    if (typeof model === "object" && model !== null) {
      const { id, before, attempts } = model as Record<string, unknown>;
      if (typeof id === "string" && typeof attempts === "number")
        steps.model = {
          id,
          attempts,
          ...(typeof before === "string" || before === null ? { before } : {}),
        };
    }
    return steps;
  } catch {
    return null;
  }
}

function writePending(storage: MigrationStorage, steps: PendingSteps): void {
  try {
    if (steps.speechLanguage === undefined && steps.model === undefined)
      storage.removeItem(PENDING_KEY);
    else storage.setItem(PENDING_KEY, JSON.stringify(steps));
  } catch {
    // Storage is unavailable; nothing is left to retry.
  }
}

function modelChosen(storage: MigrationStorage): boolean {
  try {
    return storage.getItem(MODEL_CHOSEN_KEY) !== null;
  } catch {
    return false;
  }
}

/** The person chose or fetched a speech model, so the migration leaves models to them for good. */
export function markDictationModelChosen(
  storage: MigrationStorage | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(MODEL_CHOSEN_KEY, "1");
  } catch {
    return;
  }
  const steps = readPending(storage);
  if (steps?.model)
    writePending(
      storage,
      steps.speechLanguage === undefined ? {} : { speechLanguage: steps.speechLanguage },
    );
}

async function selectPendingModel(
  model: NonNullable<PendingSteps["model"]>,
  models: NonNullable<DictationMigrationIo["localModels"]>,
  chosen: () => boolean,
): Promise<PendingSteps["model"]> {
  const retry = (before: string | null | undefined) =>
    model.attempts + 1 < MODEL_ATTEMPTS
      ? { id: model.id, attempts: model.attempts + 1, ...(before === undefined ? {} : { before }) }
      : undefined;
  let selected: string | null;
  try {
    selected = await models.selected();
  } catch {
    return retry(model.before);
  }
  if (selected === model.id || chosen()) return undefined;
  if (model.before !== undefined && selected !== model.before) return undefined;
  try {
    await models.select(model.id);
    return undefined;
  } catch {
    return retry(model.before === undefined ? selected : model.before);
  }
}

async function runPendingSteps(
  steps: PendingSteps,
  io: DictationMigrationIo,
  chosen: () => boolean,
): Promise<PendingSteps> {
  let speechLanguage: string | undefined;
  if (steps.speechLanguage !== undefined && io.settings().speechLanguage === "auto") {
    const saved = await io.setSpeechLanguage(steps.speechLanguage).then(
      () => true,
      () => false,
    );
    if (!saved) speechLanguage = steps.speechLanguage;
  }
  // Without this computer's environment the model waits, uncounted, for a start that has it.
  const model =
    steps.model && io.localModels && !chosen()
      ? await selectPendingModel(steps.model, io.localModels, chosen)
      : steps.model;
  return {
    ...(speechLanguage === undefined ? {} : { speechLanguage }),
    ...(model && !chosen() ? { model } : {}),
  };
}

/** Moves saved voice settings into the audio grant once, then finishes what is left. */
export async function migrateDictationSettings(io: DictationMigrationIo): Promise<void> {
  const storage = io.storage;
  if (!storage) return;
  let steps: PendingSteps | null;
  let migrated: boolean;
  try {
    migrated = storage.getItem(MIGRATED_KEY) !== null;
  } catch {
    return;
  }
  if (migrated) steps = readPending(storage);
  else {
    const settings = io.settings();
    const legacy =
      settings.voiceCatalogModelId === null
        ? await io.hadLegacySelection().catch(() => false)
        : false;
    const language = settings.voiceExtendedLanguagePreference ?? settings.voiceLanguagePreference;
    const plan = planDictationSettingsMigration({
      settings,
      hasGrant: io.hasGrant(),
      localEnvironmentId: io.localEnvironmentId,
      primaryEnvironmentId: io.primaryEnvironmentId,
      legacyModelId: legacyDictationCatalogModel(legacy, language, io.preferredLanguages()),
    });
    if (plan.destination !== undefined) io.chooseDestination(plan.destination);
    steps = {
      ...(plan.speechLanguage ? { speechLanguage: plan.speechLanguage } : {}),
      ...(plan.localModelId && !modelChosen(storage)
        ? { model: { id: plan.localModelId, attempts: 0 } }
        : {}),
    };
    writePending(storage, steps);
    try {
      storage.setItem(MIGRATED_KEY, "1");
    } catch {
      // Storage is unavailable; the next start plans again and keeps any grant made since.
    }
  }
  if (steps) writePending(storage, await runPendingSteps(steps, io, () => modelChosen(storage)));
}

function browserStorage(): MigrationStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

let running = false;

export function DictationSettingsMigration() {
  const hydrated = useClientSettingsHydrated();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prepared = Option.getOrNull(usePreparedConnection(localEnvironmentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves saved voice settings into the audio grant once settings and this computer's environment load
  useEffect(() => {
    if (!hydrated || running) return;
    // Wait for this computer's environment when it exists, so its model can be selected.
    if (localEnvironmentId !== null && prepared === null) return;
    running = true;
    void migrateDictationSettings({
      storage: browserStorage(),
      settings: getClientSettings,
      setSpeechLanguage: (speechLanguage) =>
        updateClientSettings({ speechLanguage }).then(() => undefined),
      hasGrant: hasAudioChoice,
      chooseDestination: chooseAudioDestination,
      hadLegacySelection: async () => Boolean(await getVoiceBridge()?.hadLegacySelection?.()),
      preferredLanguages: preferredSpeechLanguages,
      localEnvironmentId,
      primaryEnvironmentId,
      localModels: prepared
        ? {
            selected: async () => {
              const status = await runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared));
              return status.supported ? status.modelId : null;
            },
            select: (modelId) =>
              runEnvironmentSpeech(selectEnvironmentSpeechModel(prepared, modelId)).then(
                () => undefined,
              ),
          }
        : null,
    }).finally(() => {
      running = false;
    });
  }, [hydrated, localEnvironmentId, primaryEnvironmentId, prepared]);
  return null;
}

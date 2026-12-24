import {
  supportsPodcastLanguage,
  DesktopPodcastNarrator,
  PODCAST_LANGUAGES,
  type CloudDictationChoice,
  type PodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { canNarrateWithGrok } from "@t3tools/shared/podcastDocument";
import type { NarrationPreference } from "../voice/PodcastNarrationSettings";

type SpeechModel = NonNullable<NarrationPreference["podcastSpeechModel"]>;
export const automaticHebrewNarrator = "chatterbox";
type CloudSelection = NonNullable<NarrationPreference["podcastCloudSelection"]>;

export const podcastCloudProviderNames = {
  openai: "OpenAI",
  xai: "xAI",
  openrouter: "OpenRouter",
} satisfies Record<CloudSelection["provider"], string>;

export type PodcastNarrator =
  | { kind: "phonon"; engineId: ProviderInstanceId; fallback?: SpeechModel }
  | { kind: "desktop"; model: DesktopPodcastNarrator; installed: boolean }
  | { kind: "kokoro"; model: SpeechModel; installed: boolean }
  | { kind: "local-phonon" }
  | { kind: "grok"; engineId: ProviderInstanceId }
  | ({ kind: "cloud" } & CloudSelection)
  | {
      kind:
        | "off"
        | "cloud-unselected"
        | "phonon-unavailable"
        | "grok-unavailable"
        | "chatgpt-unsupported";
    };

/** The Scient Agent that can narrate with its Grok sign-in. */
export function podcastGrokInstance(
  providers: readonly ServerProvider[] | undefined,
): ProviderInstanceId | undefined {
  return providers?.find(canNarrateWithGrok)?.instanceId;
}

/** A browser uses Automatic for desktop preferences without changing the saved preference. */
export function podcastNarrationEngineForPlatform(
  engine: NarrationPreference["podcastNarrationEngine"],
  model: NarrationPreference["podcastSpeechModel"],
  desktop: boolean,
) {
  // Before the engine preference existed, choosing FP32 selected desktop Kokoro.
  if (engine === undefined && model === "fp32") return desktop ? "local" : "auto";
  if (
    !desktop &&
    (engine === "local" || DesktopPodcastNarrator.literals.some((narrator) => narrator === engine))
  )
    return "auto";
  return engine;
}

export function resolvePodcastNarrator(
  preference: NarrationPreference,
  environmentId: EnvironmentId,
  phononInstance: ProviderInstanceId | undefined,
  grokInstance?: ProviderInstanceId | undefined,
  local?: {
    installed: readonly DesktopPodcastNarrator[];
    kokoro: readonly SpeechModel[];
    phonon: boolean;
    language: PodcastLanguage;
  },
): PodcastNarrator {
  const engine = podcastNarrationEngineForPlatform(
    preference.podcastNarrationEngine,
    preference.podcastSpeechModel,
    local !== undefined,
  );
  const cloud = preference.podcastCloudSelection;
  const desktop = DesktopPodcastNarrator.literals.find((value) => value === engine);
  if (desktop)
    return {
      kind: "desktop",
      model: desktop,
      installed: local?.installed.includes(desktop) ?? false,
    };
  const kokoro = preference.podcastSpeechModel ?? "q8";
  if (engine === "local")
    return { kind: "kokoro", model: kokoro, installed: local?.kokoro.includes(kokoro) ?? false };
  if (engine === "off") return { kind: "off" };
  if (engine === "chatgpt") return { kind: "chatgpt-unsupported" };
  if (engine === "cloud") {
    return cloud?.environmentId === environmentId
      ? { kind: "cloud", ...cloud }
      : { kind: "cloud-unselected" };
  }
  if (engine === "grok")
    return grokInstance ? { kind: "grok", engineId: grokInstance } : { kind: "grok-unavailable" };
  if (engine !== "phonon" && local?.language === "he")
    return {
      kind: "desktop",
      model: automaticHebrewNarrator,
      installed: local.installed.includes(automaticHebrewNarrator),
    };
  const fallback = engine !== "phonon" ? local?.kokoro[0] : undefined;
  if (phononInstance)
    return { kind: "phonon", engineId: phononInstance, ...(fallback ? { fallback } : {}) };
  if (local?.phonon) return { kind: "local-phonon" };
  if (fallback) return { kind: "kokoro", model: fallback, installed: true };
  return { kind: "phonon-unavailable" };
}

export function cloudChoiceSupportsNarration(
  choice: CloudDictationChoice,
): choice is CloudDictationChoice & { provider: CloudSelection["provider"] } {
  return (
    !choice.baseUrl &&
    !choice.needsModel &&
    (choice.provider === "openai" || choice.provider === "xai" || choice.provider === "openrouter")
  );
}

/** The speech service that voices the episode, when it is not Phonon. */
export function podcastSpeechProvider(narrator: PodcastNarrator) {
  if (narrator.kind === "desktop") return narrator.model;
  return narrator.kind === "cloud"
    ? narrator.provider
    : narrator.kind === "grok"
      ? ("grok" as const)
      : undefined;
}

/** Automatic selects a narrator for each language. Downloads affect readiness, not the list. */
export function podcastNarrationLanguages(
  narratorFor: (language: PodcastLanguage) => PodcastNarrator,
) {
  return PODCAST_LANGUAGES.filter((language) =>
    supportsPodcastLanguage(podcastSpeechProvider(narratorFor(language)), language),
  );
}

export function podcastNarratorIssue(
  narrator: PodcastNarrator,
  language: PodcastLanguage,
  cloud: { choices: readonly CloudDictationChoice[]; loading: boolean; failed: boolean },
  available: { hasProject: boolean; canNarrateRemotely: boolean },
) {
  if (
    narrator.kind === "off" ||
    narrator.kind === "cloud-unselected" ||
    narrator.kind === "phonon-unavailable" ||
    narrator.kind === "grok-unavailable" ||
    narrator.kind === "chatgpt-unsupported"
  )
    return narrator.kind;
  if (!supportsPodcastLanguage(podcastSpeechProvider(narrator), language)) return "language";
  if ((narrator.kind === "desktop" || narrator.kind === "kokoro") && !narrator.installed)
    return "desktop-model-unavailable";
  if (narrator.kind !== "cloud") return null;
  if (!available.hasProject) return "project";
  if (!available.canNarrateRemotely) return "permission";
  if (cloud.loading) return "checking-key";
  if (cloud.failed) return "key-check-failed";
  const choice = cloud.choices.find(
    (choice) => choice.id === narrator.engineId && choice.provider === narrator.provider,
  );
  if (!choice || choice.reconnect) return "key-disconnected";
  if (!cloudChoiceSupportsNarration(choice)) return "cloud-unsupported";
  return null;
}

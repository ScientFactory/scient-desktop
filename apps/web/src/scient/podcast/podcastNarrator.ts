import {
  supportsPodcastLanguage,
  type CloudDictationChoice,
  type EnvironmentId,
  type PodcastLanguage,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { canNarrateWithGrok } from "@t3tools/shared/podcastDocument";
import type { NarrationPreference } from "../voice/PodcastNarrationSettings";

type CloudSelection = NonNullable<NarrationPreference["podcastCloudSelection"]>;

export const podcastCloudProviderNames = {
  openai: "OpenAI",
  xai: "xAI",
  openrouter: "OpenRouter",
} satisfies Record<CloudSelection["provider"], string>;

export type PodcastNarrator =
  | { kind: "phonon"; engineId: ProviderInstanceId }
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

export function resolvePodcastNarrator(
  preference: NarrationPreference,
  environmentId: EnvironmentId,
  phononInstance: ProviderInstanceId | undefined,
  grokInstance?: ProviderInstanceId | undefined,
): PodcastNarrator {
  const { podcastNarrationEngine: engine, podcastCloudSelection: cloud } = preference;
  if (engine === "off") return { kind: "off" };
  if (engine === "chatgpt") return { kind: "chatgpt-unsupported" };
  if (engine === "cloud") {
    return cloud?.environmentId === environmentId
      ? { kind: "cloud", ...cloud }
      : { kind: "cloud-unselected" };
  }
  if (engine === "grok")
    return grokInstance ? { kind: "grok", engineId: grokInstance } : { kind: "grok-unavailable" };
  return phononInstance
    ? { kind: "phonon", engineId: phononInstance }
    : { kind: "phonon-unavailable" };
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
  return narrator.kind === "cloud"
    ? narrator.provider
    : narrator.kind === "grok"
      ? ("grok" as const)
      : undefined;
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

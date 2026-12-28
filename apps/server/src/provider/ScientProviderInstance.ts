/**
 * App-owned extensions carried by live provider instances.
 *
 * The provider-core SPI stays provider-agnostic. Scient attaches lifecycle,
 * skill, plugin, and voice actions at the server boundary where their
 * authority lives.
 */
import type {
  ProviderDriver,
  ProviderDriverCreateInput,
  ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import type {
  ProviderConnectionActions,
  ProviderManagedRuntimeActions,
  ProviderNativeInventory,
  ProviderPluginActions,
  ProviderWorkspaceInventory,
  ProviderSkillActions,
  ProviderLiveVoiceHost,
  ProviderVoiceDictation,
  ProviderVoiceTranscriptCorrection,
} from "./ScientProviderInstanceSeams.ts";

import type { openCodexAppServerConnection } from "./CodexProvider.ts";

export interface ScientProviderInstance extends ProviderInstance {
  /** Automatic requests always address one expiring credit and share its retry key. */
  readonly consumeExpiringReset?: (
    attempt: import("./expiringReset.ts").ResetAttempt,
  ) => Effect.Effect<
    import("@t3tools/contracts/providerUsageLimits").ProviderConsumeResetCreditOutcome,
    ProviderDriverError
  >;
  readonly connectionActions?: ProviderConnectionActions | undefined;
  readonly managedRuntimeActions?: ProviderManagedRuntimeActions | undefined;
  readonly skillActions?: ProviderSkillActions | undefined;
  readonly pluginActions?: ProviderPluginActions | undefined;
  /** Inventory reported by live sessions or enrichment; the registry publishes it. */
  readonly nativeInventoryChanges?: Stream.Stream<ProviderNativeInventory> | undefined;
  readonly workspaceInventory?: ProviderWorkspaceInventory | undefined;
  /**
   * The provider's saved sign-in changed outside Scient, for example `codex login` in a terminal;
   * `changedAt` is when it was saved, in epoch milliseconds.
   */
  readonly credentialChanges?: Stream.Stream<{ readonly changedAt: number }> | undefined;
  readonly voiceTranscriptCorrection?: ProviderVoiceTranscriptCorrection | undefined;
  readonly openCodexConnection?: (
    cwd: string,
  ) => Effect.Effect<
    Effect.Success<ReturnType<typeof openCodexAppServerConnection>>,
    Effect.Error<ReturnType<typeof openCodexAppServerConnection>>,
    Scope.Scope
  >;
  readonly narratePodcast?: (
    text: string,
    speaker: "first" | "second",
    voice?: import("@t3tools/contracts/scient/chatGptDictation").PhononPodcastVoice,
  ) => Effect.Effect<
    Uint8Array,
    import("@t3tools/contracts/scient/chatGptDictation").PodcastNarrationError
  >;
  /** Narrates with the agent's Grok sign-in; MP3. */
  readonly narrateGrok?: (
    text: string,
    speaker: "first" | "second",
  ) => Effect.Effect<
    Uint8Array,
    import("@t3tools/contracts/scient/chatGptDictation").PodcastNarrationError
  >;
  readonly voiceDictation?: ProviderVoiceDictation | undefined;
  readonly liveVoiceHost?: ProviderLiveVoiceHost | undefined;
}

/** Driver SPI for server-owned implementations that expose Scient actions. */
export type ScientProviderDriver<Config, R = never, UsageR = never> = Omit<
  ProviderDriver<Config, R, UsageR>,
  "create"
> & {
  readonly create: (
    input: ProviderDriverCreateInput<Config>,
  ) => Effect.Effect<ScientProviderInstance, ProviderDriverError, R | Scope.Scope>;
};

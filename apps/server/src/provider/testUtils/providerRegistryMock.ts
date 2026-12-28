import * as ProviderRegistry from "../ProviderRegistry.ts";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { ProviderVoiceTranscriptCorrection } from "../ScientProviderInstanceSeams.ts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";

export const makeProviderRegistryMock = (
  providers: ReadonlyArray<ServerProvider> = [],
): ProviderRegistry.ProviderRegistry["Service"] => ({
  reserveInstanceModelRefresh: (instance) =>
    Effect.succeed(instance.refreshModels?.() ?? Effect.void),
  runModelRefreshRequest: (_key, run) => run,
  getProviders: Effect.succeed(providers),
  synchronizeInstanceSnapshot: () => Effect.succeed(providers),
  refresh: () => Effect.succeed(providers),
  refreshInstance: () => Effect.succeed(providers),
  refreshInstanceStrict: () => Effect.succeed(providers),
  readFreshInstance: (instanceId) => {
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    return provider
      ? Effect.succeed(provider)
      : Effect.fail(
          new ProviderRegistry.ProviderRegistryRefreshError({
            operation: "refresh",
            instanceId,
            message: "No live source is available.",
          }),
        );
  },
  refreshInstanceAfterAccountChange: () => Effect.succeed(providers),
  reloadInstance: () => Effect.succeed(providers),
  reloadInstanceStrict: () => Effect.succeed(providers),
  reloadSecretsAndRefresh: () => Effect.succeed(providers),
  rebuildMissingAndRefresh: Effect.succeed(providers),
  applySecretAndRefresh: () => Effect.succeed(providers),
  prepareUpdate: () => Effect.void,
  refreshAfterUpdate: () => Effect.succeed(providers),
  refreshWorkspaceSnapshot: () => Effect.succeed(providers),
  rescanWorkspace: () => Effect.void,
  preloadAdapter: () => Effect.void,
  runtimeModeLimits: () => Effect.succeed([]),
  invalidateModelCaches: () => Effect.void,
  refreshModelCatalog: Effect.void,
  refreshUsageLimits: () => Effect.void,
  getProviderMaintenanceCapabilitiesForInstance: (_instanceId, provider) =>
    Effect.succeed(makeManualOnlyProviderMaintenanceCapabilities({ provider, packageName: null })),
  getProviderConnectionActionsForInstance: () => Effect.undefined,
  getProviderManagedRuntimeActionsForInstance: () => Effect.undefined,
  getProviderSkillActionsForInstance: () => Effect.undefined,
  // SCIENT-FORK:START — Scient Extensions provider plugins and native inventory.
  getProviderPluginActionsForInstance: () => Effect.undefined,
  recordProviderNativeInventory: () => Effect.succeed(providers),
  // SCIENT-FORK:END
  getVoiceTranscriptCorrectionForInstance: () =>
    Effect.succeed<ProviderVoiceTranscriptCorrection | undefined>(undefined),
  setProviderManagedRuntimeSummary: () => Effect.succeed([]),
  setProviderMaintenanceActionState: () => Effect.succeed(providers),
  setProviderConnectionOperation: () => Effect.succeed(providers),
  setProviderAuthenticationFailure: () => Effect.succeed(providers),
  // SCIENT-FORK: a model account's sign-in proven again by a turn.
  clearProviderAccountAuthenticationFailure: () => Effect.succeed(providers),
  streamChanges: Stream.empty,
});

export const layer = (providers: ReadonlyArray<ServerProvider> = []) =>
  Layer.succeed(ProviderRegistry.ProviderRegistry, makeProviderRegistryMock(providers));

import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  DroidSettings,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { customModelSettingsSource, ScientServerSettings } from "../../scientServerSettings.ts";
import { customModelDiscoverySnapshot } from "../../customModelCapabilities.ts";
import { makeDroidTextGeneration } from "../../textGeneration/DroidTextGeneration.ts";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import { makeDroidAdapterV2 } from "../../orchestration-v2/Adapters/DroidAdapterV2.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeNativeSessionShutdown } from "../NativeSessionShutdown.ts";
import {
  buildInitialDroidProviderSnapshot,
  checkDroidProviderStatusWithCapabilities,
  probeDroidCliVersion,
} from "../DroidProvider.ts";
import { enrichSnapshotWithVersionAdvisory } from "../scientVersionAdvisory.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  defaultProviderContinuationIdentity,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import {
  agentProcessEnvironment,
  withoutInheritedEnvironment,
} from "../agentProcessEnvironment.ts";
import {
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { droidMaintenance, withDroidReleaseVersion } from "../droidMaintenance.ts";
import {
  haveProviderSnapshotSettingsChanged,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  hasDroidApiKeyEnvironment,
  type DroidAccountCapabilities,
} from "../acp/DroidAcpSupport.ts";
import {
  droidProcessEnvironment,
  makeDroidConnectionActions,
  withDroidSessionShutdown,
} from "../../scient/providerLifecycle/DroidConnectionActions.ts";
import { makeDroidManagedRuntimeResolution } from "../../scient/providerLifecycle/DroidManagedRuntimeActions.ts";
import type { ScientProviderDriver, ScientProviderInstance } from "../ScientProviderInstance.ts";
import type { ProviderHost } from "@t3tools/provider-core/server/ProviderHost";
import { makeDroidCustomModelsRuntimeFactory } from "../droid/DroidCustomModels.ts";
import { makeDroidProviderStatus } from "../droid/DroidProviderStatus.ts";
import { discoverDroidInventory, setDroidSkillEnabled } from "./DroidSkills.ts";
import type { ProviderNativeInventory } from "../ScientProviderInstanceSeams.ts";

const decodeDroidSettings = Schema.decodeSync(DroidSettings);

const DRIVER_KIND = ProviderDriverKind.make("droid");
const DROID_SKILL_DISCOVERY_TIMEOUT = "12 seconds";

function canDiscoverDroidSkills(
  snapshot: Pick<ServerProvider, "enabled" | "installed" | "status" | "auth">,
): boolean {
  return (
    snapshot.enabled &&
    snapshot.installed &&
    snapshot.status !== "error" &&
    snapshot.auth.status !== "unauthenticated"
  );
}

export type DroidDriverEnv =
  | ProviderHost
  | BackgroundPolicy.BackgroundPolicy
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderLatestVersions.ProviderLatestVersions
  | HttpClient.HttpClient
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ServerConfig
  | ServerSettingsService
  | ScientServerSettings;

const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
    readonly runtime: NonNullable<NonNullable<ServerProvider["connection"]>["runtime"]>;
    readonly assistedAccountActionsAllowed: boolean;
  }) =>
  (
    snapshot: ServerProviderDraft,
    accountCapabilities: DroidAccountCapabilities = { devicePairing: false, logout: false },
  ): ServerProvider => {
    const connectionMethods =
      input.assistedAccountActionsAllowed &&
      accountCapabilities.devicePairing &&
      snapshot.auth.required !== false
        ? (["droid_device_pairing"] as const)
        : [];
    return {
      ...snapshot,
      instanceId: input.instanceId,
      driver: DRIVER_KIND,
      ...(input.displayName ? { displayName: input.displayName } : {}),
      ...(input.accentColor ? { accentColor: input.accentColor } : {}),
      continuation: { groupKey: input.continuationGroupKey },
      connection: {
        methods: connectionMethods,
        canDisconnect:
          input.assistedAccountActionsAllowed &&
          accountCapabilities.logout &&
          snapshot.auth.required !== false &&
          snapshot.auth.status === "authenticated",
        operation: null,
        runtime: input.runtime,
      },
    };
  };

export const DroidDriver: ScientProviderDriver<DroidSettings, DroidDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Droid",
    supportsMultipleInstances: true,
  },
  configSchema: DroidSettings,
  defaultConfig: (): DroidSettings => decodeDroidSettings({}),
  create: Effect.fn("DroidDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const random = yield* SecureRandom.SecureRandom;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const serverConfig = yield* ServerConfig;
    const serverSettings = yield* ServerSettingsService;
    const scientSettings = yield* ScientServerSettings;
    const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
    const eventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
    const platform = yield* HostProcess.Platform;
    // Every Droid process, including those started by spawners that merge the
    // server's own environment, gets the agent environment contract.
    const installationEnv = withoutInheritedEnvironment(
      agentProcessEnvironment({ instanceEnvironment: environment, platform }),
      platform,
    );
    const processEnv = droidProcessEnvironment(installationEnv);
    // Never shown from a Droid error, in a thread or in the provider's status.
    const sensitiveEnvironmentValues = (environment ?? []).flatMap((variable) =>
      variable.sensitive ? [variable.value] : [],
    );
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const managedRuntime = yield* makeDroidManagedRuntimeResolution({
      settings: config,
      baseDir: serverConfig.baseDir,
      environment: processEnv,
      spawner,
      managedInstallationAllowed: serverConfig.mode === "desktop",
    });
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: managedRuntime.effectiveBinaryPath,
    } satisfies DroidSettings;
    const resolveInstallationMaintenance = yield* makeCachedProviderMaintenanceResolution(
      (managedRuntime.usesManagedPath
        ? Effect.succeed(
            makeManualOnlyProviderMaintenanceCapabilities({
              provider: DRIVER_KIND,
              packageName: null,
            }),
          )
        : resolveProviderMaintenanceCapabilitiesEffect(droidMaintenance, {
            binaryPath: effectiveConfig.binaryPath,
            env: installationEnv,
          })
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      ),
    );
    // Explicit update execution also needs the native channel for post-update verification.
    const resolveMaintenance = (options?: { readonly fresh?: boolean }) =>
      resolveInstallationMaintenance(options).pipe(
        Effect.flatMap((capabilities) =>
          withDroidReleaseVersion(capabilities, options?.fresh === true),
        ),
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
      );
    const assistedAccountActionsAllowed = !hasDroidApiKeyEnvironment(processEnv);
    const stampIdentity = withInstanceIdentity({
      instanceId,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
      runtime: managedRuntime.summary,
      assistedAccountActionsAllowed,
    });
    const makeAcpRuntime = yield* makeDroidCustomModelsRuntimeFactory(
      customModelSettingsSource(serverSettings, scientSettings),
      instanceId,
    );

    // Scient Extensions lists the MCP servers Droid configures itself, from each full probe.
    const nativeInventory = yield* Effect.acquireRelease(
      PubSub.unbounded<ProviderNativeInventory>({ replay: 1 }),
      PubSub.shutdown,
    );
    const discoverInventoryForCwd = (
      cwd: string,
      fallback: ServerProvider["skills"] = [],
      sessionId?: string,
    ) =>
      discoverDroidInventory({
        binaryPath: effectiveConfig.binaryPath,
        cwd,
        environment: processEnv,
        sessionId,
      }).pipe(
        Effect.timeout(DROID_SKILL_DISCOVERY_TIMEOUT),
        Effect.catch((cause) =>
          Effect.logWarning("Droid native skill discovery was unavailable.", {
            cwd,
            cause,
          }).pipe(Effect.as({ skills: fallback, mcpServers: undefined })),
        ),
      );

    // Bound once the status exists; the adapter and probes report into it.
    let status: Effect.Success<ReturnType<typeof makeDroidProviderStatus>> | undefined;
    const nativeLogger = yield* makeAcpNativeLoggerFactory();
    const nativeSessions = yield* makeNativeSessionShutdown(
      yield* makeDroidAdapterV2({
        instanceId,
        settings: effectiveConfig,
        environment: processEnv,
        sensitiveEnvironmentValues,
        makeRuntime: makeAcpRuntime,
        childProcessSpawner: spawner,
        selfInvocation: yield* resolveSelfInvocation().pipe(
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail: "Could not resolve the Droid MCP bridge command.",
                cause,
              }),
          ),
        ),
        continuationRequests: yield* ProviderContinuationRequests.ProviderContinuationRequests,
        nativeLogging: (threadId) =>
          nativeLogger({
            provider: DRIVER_KIND,
            threadId,
            nativeEventLogger: eventLoggers.native,
          }),
        onAuthenticationRejected: (message) =>
          Effect.suspend(() => status?.reportAccountRejected(message) ?? Effect.void),
      }),
    );
    const orchestrationAdapter = nativeSessions.adapter;
    const textGeneration = yield* makeDroidTextGeneration(
      effectiveConfig,
      processEnv,
      makeAcpRuntime,
    );
    const connectionActions = !assistedAccountActionsAllowed
      ? undefined
      : withDroidSessionShutdown(
          makeDroidConnectionActions({
            settings: effectiveConfig,
            environment: processEnv,
            spawner,
          }),
          nativeSessions.closeSessions,
        );

    // A full probe: one Droid session shared by status, models and skills.
    const checkProvider = checkDroidProviderStatusWithCapabilities(
      effectiveConfig,
      processEnv,
      makeAcpRuntime,
      serverConfig.cwd,
      sensitiveEnvironmentValues,
    ).pipe(
      Effect.filterOrElse(
        (result) => !canDiscoverDroidSkills(result.snapshot),
        (result) =>
          discoverInventoryForCwd(serverConfig.cwd, [], result.sessionId).pipe(
            Effect.tap(({ mcpServers }) =>
              mcpServers === undefined
                ? Effect.void
                : PubSub.publish(nativeInventory, { mcpServers }),
            ),
            Effect.map(({ skills }) => ({
              ...result,
              snapshot: { ...result.snapshot, skills },
            })),
          ),
      ),
      Effect.map(({ snapshot: checkedSnapshot, accountCapabilities }) =>
        stampIdentity(checkedSnapshot, accountCapabilities),
      ),
      Effect.tap((checked) => Effect.suspend(() => status?.observeProbe(checked) ?? Effect.void)),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

    const mapSettings = (settings: ServerSettings) => ({
      provider: effectiveConfig,
      enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
      customModels: customModelDiscoverySnapshot(settings.customModels.connections, instanceId),
    });
    const snapshotSettings = {
      getSettings: serverSettings.getSettings.pipe(Effect.map(mapSettings)),
      streamSettings: serverSettings.streamChanges.pipe(Stream.map(mapSettings)),
    };
    const managedSnapshot = yield* makeManagedServerProvider<
      ProviderSnapshotSettings<DroidSettings> & {
        customModels: ReturnType<typeof customModelDiscoverySnapshot>;
      }
    >({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      // Full probes start a Droid session; the periodic check below does not.
      refreshOnInterval: false,
      initialSnapshot: (settings) =>
        buildInitialDroidProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider,
      enrichSnapshot: ({ settings, snapshot: currentSnapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((capabilities) =>
            withDroidReleaseVersion(
              capabilities,
              settings.enableProviderUpdateChecks !== false &&
                currentSnapshot.enabled &&
                currentSnapshot.installed &&
                Boolean(currentSnapshot.version),
            ),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap((maintenanceCapabilities) =>
            enrichSnapshotWithVersionAdvisory("Droid", {
              snapshot: currentSnapshot,
              maintenanceCapabilities,
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
              publishSnapshot,
              httpClient,
              latestVersions,
            }),
          ),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: `Failed to build Droid snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );
    status = yield* makeDroidProviderStatus({
      provider: managedSnapshot,
      probeVersion: probeDroidCliVersion(effectiveConfig, processEnv).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
      refreshInterval: serverSettings.getSettings.pipe(
        Effect.map(
          (settings) =>
            resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
        ),
        Effect.orElseSucceed(() => DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL),
      ),
      hasDemand: Effect.all([
        backgroundPolicy.shouldRunScopeWork({ type: "provider-status" }),
        backgroundPolicy.shouldRunScopeWork({ type: "provider-status", instanceId }),
      ]).pipe(Effect.map(([generic, instance]) => generic || instance)),
    });
    const snapshot = status.provider;

    const skillActions = {
      setEnabled: (skill: {
        readonly name: string;
        readonly path: string;
        readonly scope?: string | undefined;
        readonly enabled: boolean;
      }) =>
        setDroidSkillEnabled({
          binaryPath: effectiveConfig.binaryPath,
          cwd: serverConfig.cwd,
          environment: processEnv,
          name: skill.name,
          scope: skill.scope,
          enabled: skill.enabled,
        }).pipe(
          Effect.scoped,
          Effect.mapError((cause) => ({ message: cause.detail, cause })),
        ),
    };

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      snapshotForCwd: (cwd) =>
        !effectiveConfig.enabled
          ? snapshot.getSnapshot
          : Effect.filterOrElse(
              snapshot.getSnapshot,
              (machineSnapshot): boolean => !canDiscoverDroidSkills(machineSnapshot),
              (machineSnapshot: ServerProvider) =>
                discoverInventoryForCwd(cwd, machineSnapshot.skills).pipe(
                  Effect.map(({ skills }) => ({ ...machineSnapshot, skills })),
                ),
            ),
      orchestrationAdapter,
      textGeneration,
      skillActions,
      nativeInventoryChanges: Stream.fromPubSub(nativeInventory),
      ...(connectionActions ? { connectionActions } : {}),
      managedRuntimeActions: managedRuntime.actions,
    } satisfies ScientProviderInstance;
  }),
};

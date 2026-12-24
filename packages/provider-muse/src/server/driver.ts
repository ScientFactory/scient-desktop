import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { MuseSettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  makeLazyProviderAdapter,
  makeLazyProviderTextGeneration,
} from "@t3tools/provider-core/server/lazyAdapter";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeMuseEnvironment, MuseProviderCapabilities } from "./capabilities.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { checkMuseProviderStatus, makePendingMuseProvider } from "./status.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import type { ProviderUsageLimitsReport } from "@t3tools/provider-core/server/snapshot";
import { makeUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import { enrichMuseSnapshot, latestMuseVersion, museMaintenance } from "./maintenance.ts";
import { museUsageReader } from "./usage.ts";
import type * as MuseUsageHome from "./MuseUsageHome.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  makeCachedProviderMaintenanceResolution,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
// SCIENT-FORK:START — type the optional host prompt-composition callback.
import type { RuntimeInstructionsInput } from "@t3tools/provider-core/server/runtimeInstructions";
// SCIENT-FORK:END
// SCIENT-FORK:START — type the optional host runtime-composition hook.
import type * as Scope from "effect/Scope";
import type { ProviderDriverCreateInput } from "@t3tools/provider-core/server/driver";
// SCIENT-FORK:END

const DRIVER_KIND = ProviderDriverKind.make("muse");
const decodeMuseSettings = Schema.decodeSync(MuseSettings);

export type MuseDriverEnv =
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers;

// SCIENT-FORK:START — give the host optional runtime-copy and runtime-composition seams
// without changing the driver SPI or the package's single MSP implementation.
/** Host-owned runtime selection and instance composition for one Muse instance. */
export interface MuseRuntimeResolution<Requirements = never, Extension extends object = {}> {
  /** The executable every status probe, session and generation of this instance launches. */
  readonly binaryPath: string;
  readonly decorateSnapshot: (snapshot: ServerProvider) => ServerProvider;
  readonly composeInstance: (
    instance: ProviderInstance,
  ) => Effect.Effect<ProviderInstance & Extension, ProviderDriverError, Requirements | Scope.Scope>;
}

export interface MuseDriverOptions<Requirements = never, Extension extends object = {}> {
  /** Host-owned runtime text; absent means the package's generic T3 default. */
  readonly runtimeInstructions?: (input: RuntimeInstructionsInput) => string;
  // SCIENT-FORK:START — host awareness rides the first turn and again only when it changes.
  /** Host awareness for the session's granted MCP capabilities; absent sends none. */
  readonly scientAwareness?: (capabilities: ReadonlySet<string>) => string;
  // SCIENT-FORK:END
  /** Host-owned runtime selection; receives the environment Muse is launched with. */
  readonly resolveRuntime?: (
    input: ProviderDriverCreateInput<MuseSettings> & {
      readonly processEnvironment: NodeJS.ProcessEnv;
    },
  ) => Effect.Effect<
    MuseRuntimeResolution<Requirements, Extension>,
    ProviderDriverError,
    Requirements | Scope.Scope
  >;
}

export interface MuseDriverFactory<
  Requirements = never,
  Extension extends object = {},
> extends ProviderDriver<
  MuseSettings,
  MuseDriverEnv | Requirements,
  Path.Path | MuseUsageHome.MuseUsageHome
> {
  readonly create: (
    input: ProviderDriverCreateInput<MuseSettings>,
  ) => Effect.Effect<
    ProviderInstance & Extension,
    ProviderDriverError,
    MuseDriverEnv | Requirements | Scope.Scope
  >;
}
// SCIENT-FORK:END

// SCIENT-FORK:START — expose an optional app-copy factory while retaining one generic driver.
export const makeMuseDriver = <Requirements = never, Extension extends object = {}>(
  options: MuseDriverOptions<Requirements, Extension> = {},
): MuseDriverFactory<Requirements, Extension> => ({
  // SCIENT-FORK:END
  driverKind: DRIVER_KIND,
  metadata: { displayName: "Muse Code", supportsMultipleInstances: true },
  usage: museUsageReader,
  configSchema: MuseSettings,
  defaultConfig: () => decodeMuseSettings({}),
  // SCIENT-FORK:START — the runtime hook receives the complete create input.
  create: Effect.fn("MuseDriver.create")(function* (input) {
    const { instanceId, displayName, accentColor, environment, enabled, config } = input;
    // SCIENT-FORK:END
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const host = yield* ProviderHost.ProviderHost;
    const eventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
    const { cwd } = host.paths;
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const hostEnvironment = yield* HostProcess.Environment;
    // Drop an inherited META_API_KEY so Muse uses its login; an instance value still wins.
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      environment,
      makeMuseEnvironment(hostEnvironment),
    );
    // SCIENT-FORK:START — a host may select the executable this instance launches.
    const runtime = options.resolveRuntime
      ? yield* options.resolveRuntime({ ...input, processEnvironment })
      : undefined;
    // SCIENT-FORK:END
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath:
        // SCIENT-FORK:START — host-selected executable.
        runtime?.binaryPath ??
        // SCIENT-FORK:END
        expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
    } satisfies MuseSettings;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const identify = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    // SCIENT-FORK:START — host lifecycle presentation on every published snapshot.
    const stampIdentity = (draft: Parameters<typeof identify>[0]) =>
      runtime ? runtime.decorateSnapshot(identify(draft)) : identify(draft);
    // SCIENT-FORK:END
    // Only a running CLI reports usage; status probes cannot fetch it.
    const latestUsage = yield* Ref.make<ProviderUsageLimitsReport | undefined>(undefined);
    const usagePermit = yield* Semaphore.make(1);
    const withLatestUsage = (provider: ServerProvider) =>
      Ref.get(latestUsage).pipe(
        Effect.map((report): ServerProvider =>
          report
            ? {
                ...provider,
                ...(report.authLabel
                  ? { auth: { ...provider.auth, label: report.authLabel } }
                  : {}),
                usageLimits: makeUsageLimits({
                  checkedAt: report.checkedAt,
                  windows: report.windows,
                }),
              }
            : provider,
        ),
      );
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const resolveInstallation = yield* makeCachedProviderMaintenanceResolution(
      resolveProviderMaintenanceCapabilitiesEffect(museMaintenance, {
        binaryPath: effectiveConfig.binaryPath,
        env: processEnvironment,
        npmCacheDir: path.join(host.paths.providerStatusCacheDir, "npm"),
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
    );
    const resolveMaintenance = Effect.fn("MuseDriver.resolveMaintenance")(function* (options?: {
      readonly fresh?: boolean;
    }) {
      const capabilities = yield* resolveInstallation(options);
      // The maintenance runner requests fresh capabilities around an explicit update
      // and needs the native target version to verify that the command actually upgraded.
      const latestVersion =
        options?.fresh && !capabilities.lookupLatestVersion
          ? yield* latestMuseVersion(processEnvironment, { fresh: true }).pipe(
              Effect.provideService(HttpClient.HttpClient, httpClient),
              Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
            )
          : undefined;
      return latestVersion !== undefined ? { ...capabilities, latestVersion } : capabilities;
    });
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<MuseSettings>>({
      // Status refresh respects update checks; explicit updates use the resolver below.
      resolveMaintenance: (options) =>
        host.settings.get.pipe(
          Effect.orDie,
          Effect.flatMap((settings) =>
            settings.enableProviderUpdateChecks
              ? resolveMaintenance(options)
              : resolveInstallation(options),
          ),
        ),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        makePendingMuseProvider(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider: checkMuseProviderStatus(effectiveConfig, processEnvironment, cwd).pipe(
        Effect.map(stampIdentity),
        Effect.flatMap(withLatestUsage),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
      awaitEnrichmentOnRefresh: true,
      enrichSnapshot: ({ settings, snapshot: currentSnapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenanceCapabilities) =>
            enrichMuseSnapshot({
              snapshot: currentSnapshot,
              maintenanceCapabilities,
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
              environment: processEnvironment,
            }),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap(publishSnapshot),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Muse Code snapshot.",
            cause,
          }),
      ),
    );
    const modelCatalog = snapshot.getSnapshot.pipe(Effect.map((current) => current.models));
    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: DRIVER_KIND,
      // SCIENT-FORK:START — the adapter accepts the host MCP session before it loads.
      mcpSessionInjection: true,
      // SCIENT-FORK:END
      getCapabilities: () => Effect.succeed(MuseProviderCapabilities),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      loadModule: () => import("./adapter.ts"),
      create: ({ makeMuseAdapter }) =>
        makeMuseAdapter({
          instanceId,
          settings: effectiveConfig,
          environment: processEnvironment,
          modelCatalog,
          ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
          continuationRequests,
          // SCIENT-FORK:START — one provider driver; host copy goes in at adapter creation.
          ...(options.runtimeInstructions === undefined
            ? {}
            : { runtimeInstructions: options.runtimeInstructions }),
          ...(options.scientAwareness === undefined
            ? {}
            : { scientAwareness: options.scientAwareness }),
          // SCIENT-FORK:END
          onUsageLimits: (report) =>
            usagePermit.withPermits(1)(
              Effect.gen(function* () {
                const previous = yield* Ref.get(latestUsage);
                if (previous && Date.parse(report.checkedAt) < Date.parse(previous.checkedAt))
                  return;
                yield* Ref.set(latestUsage, report);
                yield* snapshot.applyUsageLimits({ ...report, complete: true });
              }),
            ),
        }),
    });
    const textGeneration = yield* makeLazyProviderTextGeneration({
      driver: DRIVER_KIND,
      // SCIENT-FORK: the loaded Muse text generation writes podcast scripts.
      podcastText: true,
      load: Effect.promise(() => import("./textGeneration.ts")).pipe(
        Effect.flatMap(({ makeMuseTextGeneration }) =>
          makeMuseTextGeneration(effectiveConfig, {
            environment: processEnvironment,
            modelCatalog,
          }),
        ),
      ),
    });
    const instance = {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot: { ...snapshot, resolveMaintenance, refreshUsage: () => Effect.void },
      orchestrationAdapter,
      textGeneration,
    } satisfies ProviderInstance;
    // SCIENT-FORK:START — host-owned instance composition.
    return runtime
      ? yield* runtime.composeInstance(instance)
      : (instance as ProviderInstance & Extension);
    // SCIENT-FORK:END
  }),
  // SCIENT-FORK:START — close the optional host-copy driver factory.
});
// SCIENT-FORK:END

/** @public Upstream-compatible default for hosts without an app-owned prompt composition. */
// SCIENT-FORK:START — instantiate the package default through the same host-copy factory.
export const MuseDriver: ProviderDriver<
  MuseSettings,
  MuseDriverEnv,
  Path.Path | MuseUsageHome.MuseUsageHome
> = makeMuseDriver();
// SCIENT-FORK:END

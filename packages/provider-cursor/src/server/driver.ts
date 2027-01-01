/**
 * Host runtime resolution must not move host lifecycle policy into the generic Cursor SDK driver.
 * @module provider/Drivers/CursorDriver
 */
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { CursorSettings } from "../settings.ts";
import type { SDKModel } from "@cursor/sdk";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Scope from "effect/Scope";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  makeLazyProviderAdapter,
  makeLazyProviderTextGeneration,
} from "@t3tools/provider-core/server/lazyAdapter";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import type {
  CursorAdapterDriverEnv,
  // SCIENT-FORK:START — type the optional host copy passed through the runtime resolver.
  CursorAdapterOptions,
  // SCIENT-FORK:END
  CursorTurnStartErrorMapper,
} from "./adapter.ts";
import { CursorProviderCapabilities } from "./capabilities.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { buildInitialCursorProviderSnapshot, checkCursorProviderStatus } from "./status.ts";
import * as CursorSdkCatalog from "./CursorSdkCatalog.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderDriverCreateInput,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilitiesResolver,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { DEFAULT_CURSOR_API_ENDPOINT } from "./apiKey.ts";
import { readCursorEnabledPlugins } from "./enabledPlugins.ts";
import { makeCursorMachineSkillCatalog, probeCursorSkills } from "./skills.ts";
import { makeCursorCommandCatalog } from "./commandCatalog.ts";
import { cursorRuntimeModeLimits } from "./windowsSandbox.ts"; // SCIENT-FORK
import { makeCursorAuth } from "./auth.ts";
import * as CursorCredentialStore from "./credentialStore.ts";
import { cursorRateModel } from "./accountUsage.ts";
import { readCursorUsageLimits } from "./usageLimits.ts";
import * as CursorAgentSdk from "./CursorAgentSdk.ts";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import * as CursorSdk from "./CursorSdk.ts";
import * as CursorUsageAccounts from "./CursorUsageAccounts.ts";
import { withInstanceEnvironment } from "./workerEnvironment.ts";

const decodeCursorSettings = Schema.decodeSync(CursorSettings);
const isSdkRunnerError = Schema.is(CursorAgentSdk.CursorAgentSdkRunnerError);

const DRIVER_KIND = ProviderDriverKind.make("cursor");
const MAINTENANCE_CAPABILITIES = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
});

export type CursorDriverEnv =
  | CursorAdapterDriverEnv
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | Path.Path
  | CursorSdk.CursorSdk
  | ProviderHost.ProviderHost;

export interface CursorRuntimeResolverInput extends ProviderDriverCreateInput<CursorSettings> {
  /** The base directory selected by the host's provider runtime. */
  readonly baseDir: string;
  /** Host process environment before per-instance overrides. */
  readonly hostEnvironment: NodeJS.ProcessEnv;
  /** Host process environment with the instance overrides applied. */
  readonly processEnv: NodeJS.ProcessEnv;
}

/**
 * Host effectiveEnvironment governs status, skills and text generation.
 * The SDK adapter receives explicit instance configuration to avoid inheriting arbitrary resolver state.
 */
export interface CursorRuntimeResolution<Requirements = never, Extension extends object = {}> {
  readonly effectiveConfig: CursorSettings;
  readonly effectiveEnvironment: NodeJS.ProcessEnv;
  readonly maintenanceResolver?: ProviderMaintenanceCapabilitiesResolver;
  /** Host-owned mapping that may retain an already observed native-delivery receipt. */
  readonly turnStartError?: CursorTurnStartErrorMapper;
  // SCIENT-FORK:START — host-owned copy is optional and does not move runtime policy.
  /** Host-owned prompt policy; absent means the package's generic T3 default. */
  readonly orchestrationPromptForFirstRun?: CursorAdapterOptions["orchestrationPromptForFirstRun"];
  /** Host-owned runtime policy; absent means the package's generic T3 default. */
  readonly runtimeInstructions?: CursorAdapterOptions["runtimeInstructions"];
  // SCIENT-FORK:END
  /** Called after the package stamps the canonical provider-instance identity. */
  readonly decorateSnapshot?: (snapshot: ServerProvider) => ServerProvider;
  /** Compose host-owned lifecycle capabilities around the generic instance. */
  readonly composeInstance: (
    instance: ProviderInstance,
  ) => Effect.Effect<ProviderInstance & Extension, ProviderDriverError, Requirements>;
}

export interface CursorDriverOptions<Requirements = never, Extension extends object = {}> {
  readonly resolveRuntime?: (
    input: CursorRuntimeResolverInput,
  ) => Effect.Effect<
    CursorRuntimeResolution<Requirements, Extension>,
    ProviderDriverError,
    Requirements
  >;
}

export interface CursorDriverFactory<
  Requirements = never,
  Extension extends object = {},
> extends ProviderDriver<
  CursorSettings,
  CursorDriverEnv | Requirements,
  CursorUsageAccounts.CursorUsageAccounts
> {
  readonly create: (
    input: ProviderDriverCreateInput<CursorSettings>,
  ) => Effect.Effect<
    ProviderInstance & Extension,
    ProviderDriverError,
    CursorDriverEnv | Requirements | Scope.Scope
  >;
}

export function makeCursorDriver<Requirements = never, Extension extends object = {}>(
  options: CursorDriverOptions<Requirements, Extension> = {},
): CursorDriverFactory<Requirements, Extension> {
  return {
    driverKind: DRIVER_KIND,
    metadata: {
      displayName: "Grok Build",
      supportsMultipleInstances: true,
    },
    configSchema: CursorSettings,
    defaultConfig: (): CursorSettings => decodeCursorSettings({}),
    usage: {
      kind: "scan",
      provider: "cursor",
      rateModel: cursorRateModel,
      scan: ({ instances, windowStartMs, retentionCutoffMs, awaitRefresh }) =>
        CursorUsageAccounts.CursorUsageAccounts.pipe(
          Effect.flatMap((accounts) =>
            accounts.scan({
              instances,
              windowStartMs,
              retentionCutoffMs,
              awaitRefresh,
            }),
          ),
        ),
    },
    create: Effect.fn("CursorDriver.create")(function* (input) {
      const host = yield* ProviderHost.ProviderHost;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const httpClient = yield* HttpClient.HttpClient;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const sdkRunner = yield* withInstanceEnvironment(
        yield* CursorAgentSdk.CursorAgentSdkRunner,
        input.environment,
      );
      const platform = yield* HostProcess.Platform; // SCIENT-FORK
      const hostEnvironment = yield* HostProcess.Environment;
      const processEnv = yield* mergeProviderInstanceEnvironment(
        input.environment,
        hostEnvironment,
      );
      const runtime: CursorRuntimeResolution<Requirements, Extension> = options.resolveRuntime
        ? yield* options.resolveRuntime({
            ...input,
            baseDir: host.paths.baseDir,
            hostEnvironment,
            processEnv,
          })
        : {
            effectiveConfig: { ...input.config, enabled: input.enabled },
            effectiveEnvironment: processEnv,
            composeInstance: (instance: ProviderInstance) =>
              Effect.succeed(instance as ProviderInstance & Extension),
          };
      const effectiveConfig = {
        ...runtime.effectiveConfig,
        enabled: input.enabled,
      } satisfies CursorSettings;
      const effectiveEnvironment = runtime.effectiveEnvironment;
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER_KIND,
        instanceId: input.instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        instanceId: input.instanceId,
        driverKind: DRIVER_KIND,
        displayName: input.displayName ?? "Grok Build",
        accentColor: input.accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });

      const credentials = yield* CursorCredentialStore.makeCursorCredentialStore(
        input.instanceId,
        path.join(
          host.paths.stateDir,
          "provider-auth",
          encodeURIComponent(input.instanceId),
          "cursor.json",
        ),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId: input.instanceId,
              detail: "Could not open the Grok Build credential store.",
              cause,
            }),
        ),
      );
      const auth = yield* makeCursorAuth({
        instanceId: input.instanceId,
        displayName: input.displayName ?? "Grok Build",
        enabled: input.enabled,
        ...(processEnv.CURSOR_API_KEY ? { apiKey: processEnv.CURSOR_API_KEY } : {}),
        store: credentials.store,
        credentialBinding: credentials.binding,
        onChanged: (signedIn): Effect.Effect<void, ProviderSetupError> =>
          invalidatePlugins.pipe(
            Effect.andThen(snapshot.refresh),
            Effect.flatMap((provider) =>
              !signedIn || provider.auth.status === "authenticated"
                ? Effect.void
                : Effect.fail(
                    new ProviderSetupError({
                      instanceId: input.instanceId,
                      operation: "start",
                      detail:
                        provider.message ?? "Could not verify the Grok Build sign-in. Try again.",
                    }),
                  ),
            ),
          ),
      });
      const endpoint =
        effectiveConfig.apiEndpoint?.trim() || effectiveEnvironment.CURSOR_API_ENDPOINT?.trim();
      const [enabledPlugins, invalidatePlugins] = yield* Effect.cachedInvalidateWithTTL(
        endpoint && endpoint.replace(/\/$/, "") !== DEFAULT_CURSOR_API_ENDPOINT
          ? Effect.succeed([])
          : auth.requireApiKey.pipe(
              Effect.flatMap(readCursorEnabledPlugins),
              Effect.tapError((error) =>
                Effect.logDebug("Cursor plugin lookup unavailable", {
                  instanceId: input.instanceId,
                  reason: error._tag,
                }),
              ),
              Effect.provideService(HttpClient.HttpClient, httpClient),
            ),
        (exit) => (Exit.isSuccess(exit) ? "30 seconds" : "3 seconds"),
      );
      const readEnabledPlugins = enabledPlugins.pipe(Effect.orElseSucceed(() => []));

      const stampSnapshot = (draft: ServerProviderDraft): ServerProvider => {
        const identified = stampIdentity({
          ...draft,
          setup: { canAuthenticate: !auth.usesApiKey, canInstall: false },
          auth: {
            ...draft.auth,
            canLogout: !auth.usesApiKey,
          },
        });
        return runtime.decorateSnapshot?.(identified) ?? identified;
      };

      let catalogModels: ReadonlyArray<ServerProviderModel> = [];
      let catalogSdkModels: ReadonlyArray<SDKModel> = [];
      // The status check needs api.cursor.com, so a failure Cursor did not answer with a 4xx
      // (a network outage, timeout or 5xx) is retried soon, not after a full interval.
      let catalogRejected = false;
      const orchestrationAdapter = yield* makeLazyProviderAdapter({
        instanceId: input.instanceId,
        driver: DRIVER_KIND,
        getCapabilities: () => Effect.succeed(CursorProviderCapabilities),
        planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
        loadModule: () => import("./adapter.ts"),
        create: ({ makeCursorAdapter }) =>
          makeCursorAdapter({
            instanceId: input.instanceId,
            environment: effectiveEnvironment,
            readEnabledPlugins,
            ...(runtime.turnStartError ? { turnStartError: runtime.turnStartError } : {}),
            ...(runtime.orchestrationPromptForFirstRun === undefined
              ? {}
              : { orchestrationPromptForFirstRun: runtime.orchestrationPromptForFirstRun }),
            ...(runtime.runtimeInstructions === undefined
              ? {}
              : { runtimeInstructions: runtime.runtimeInstructions }),
            getModels: () => catalogModels,
            getSdkModels: () => catalogSdkModels,
          }).pipe(
            Effect.provideService(CursorAgentSdk.CursorAgentSdkRunner, {
              ...sdkRunner,
              open: (openInput) =>
                auth.requireApiKey.pipe(
                  Effect.flatMap((apiKey) =>
                    Effect.acquireRelease(
                      sdkRunner
                        .open({
                          ...openInput,
                          options: { ...openInput.options, apiKey },
                        })
                        .pipe(
                          Effect.flatMap((session) =>
                            Effect.cached(session.close).pipe(
                              Effect.map((close) => ({ ...session, close })),
                            ),
                          ),
                        ),
                      (session) => session.close.pipe(Effect.ignore),
                      { interruptible: openInput.forkFrom !== undefined },
                    ),
                  ),
                  auth.withAccess,
                  Effect.mapError((cause) =>
                    isSdkRunnerError(cause)
                      ? cause
                      : new CursorAgentSdk.CursorAgentSdkRunnerError({
                          method: "open",
                          cause,
                        }),
                  ),
                ),
            }),
          ),
      });
      const textGeneration = yield* makeLazyProviderTextGeneration({
        driver: DRIVER_KIND,
        // SCIENT-FORK: the loaded Cursor text generation writes podcast scripts.
        podcastText: true,
        load: Effect.promise(() => import("./textGeneration.ts")).pipe(
          Effect.flatMap(({ makeCursorTextGeneration }) =>
            makeCursorTextGeneration(
              effectiveConfig,
              effectiveEnvironment,
              auth.requireApiKey,
              auth.withAccess,
              () => catalogModels,
              () => catalogSdkModels,
              sdkRunner,
            ),
          ),
        ),
      });
      const readMachineSkills = (yield* makeCursorMachineSkillCatalog(effectiveEnvironment).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      )).pipe(Effect.catch((error) => Effect.logWarning(error.message).pipe(Effect.as(undefined))));
      const checkProvider = auth.readApiKey.pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.flatMap((apiKey) =>
          checkCursorProviderStatus(
            effectiveConfig,
            { ...effectiveEnvironment, CURSOR_API_KEY: apiKey },
            auth.usesApiKey ? "api-key" : "browser",
          ).pipe(
            Effect.filterOrElse(
              (providerSnapshot) => !(effectiveConfig.enabled && providerSnapshot.installed),
              (providerSnapshot) =>
                Effect.gen(function* () {
                  const skills = yield* readMachineSkills;
                  const usageLimits =
                    providerSnapshot.auth.status === "authenticated"
                      ? yield* readCursorUsageLimits(effectiveConfig, {
                          ...effectiveEnvironment,
                          CURSOR_API_KEY: apiKey,
                        })
                      : undefined;
                  return {
                    ...providerSnapshot,
                    ...(skills === undefined ? {} : { skills }),
                    ...(usageLimits === undefined ? {} : { usageLimits }),
                  };
                }),
            ),
          ),
        ),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.map(stampSnapshot),
        Effect.tap((provider) =>
          Effect.sync(() => {
            // A failed check lists only custom models, so keep the last loaded catalog.
            if (provider.models.some((model) => !model.isCustom)) {
              catalogModels = provider.models;
            }
          }),
        ),
        Effect.provideServiceEffect(
          CursorSdkCatalog.CursorSdkCatalog,
          Effect.map(CursorSdkCatalog.CursorSdkCatalog, (catalog) =>
            CursorSdkCatalog.CursorSdkCatalog.of({
              // Untraced: CursorSdkCatalog.read already spans this call.
              read: Effect.fnUntraced(function* (apiKey) {
                catalogRejected = false;
                const snapshot = yield* catalog.read(apiKey).pipe(
                  Effect.tapError((error) =>
                    Effect.sync(() => {
                      catalogRejected = error.status !== undefined && error.status < 500;
                    }),
                  ),
                );
                if (snapshot.models.length > 0) catalogSdkModels = snapshot.models;
                return snapshot;
              }),
            }),
          ),
        ),
        Effect.provide(CursorSdkCatalog.layer),
        Effect.provideService(HttpClient.HttpClient, httpClient),
      );

      const resolveMaintenance = runtime.maintenanceResolver
        ? yield* makeCachedProviderMaintenanceResolution(
            resolveProviderMaintenanceCapabilitiesEffect(runtime.maintenanceResolver, {
              ...(effectiveConfig.binaryPath === undefined
                ? {}
                : { binaryPath: effectiveConfig.binaryPath }),
              env: effectiveEnvironment,
            }).pipe(
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
            ),
          )
        : () => Effect.succeed(MAINTENANCE_CAPABILITIES);
      const checkUsageLimits = auth.readApiKey.pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.flatMap((apiKey) =>
          readCursorUsageLimits(effectiveConfig, {
            ...effectiveEnvironment,
            CURSOR_API_KEY: apiKey,
          }),
        ),
        Effect.provideService(HttpClient.HttpClient, httpClient),
      );

      const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
      const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<CursorSettings>>({
        resolveMaintenance,
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        initialSnapshot: (settings) =>
          buildInitialCursorProviderSnapshot(settings.provider).pipe(Effect.map(stampSnapshot)),
        checkProvider,
        checkUsageLimits,
        retryCheckSoon: (provider) =>
          provider.enabled &&
          provider.status === "error" &&
          provider.auth.status !== "unauthenticated" &&
          !catalogRejected,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId: input.instanceId,
              detail: `Failed to build Grok Build snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );
      const commandCatalog = yield* makeCursorCommandCatalog(snapshot);

      const instance = {
        instanceId: input.instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName: input.displayName,
        accentColor: input.accentColor,
        enabled: input.enabled,
        auth: auth.controller,
        snapshot: commandCatalog.snapshot,
        snapshotForCwd: (cwd: string) =>
          !effectiveConfig.enabled
            ? commandCatalog.snapshot.getSnapshot
            : Effect.all([
                commandCatalog.snapshot.getSnapshot,
                probeCursorSkills(cwd, effectiveEnvironment, readEnabledPlugins).pipe(
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, path),
                  Effect.mapError(
                    (cause) =>
                      new ProviderDriverError({
                        driver: DRIVER_KIND,
                        instanceId: input.instanceId,
                        detail: `Failed to discover Grok Build skills for '${cwd}'`,
                        cause,
                      }),
                  ),
                ),
              ]).pipe(Effect.flatMap(([, skills]) => commandCatalog.snapshotForCwd(cwd, skills))),
        // SCIENT-FORK: a mode Windows refuses stays listed with the reason, never replaced by another.
        runtimeModeLimitsForCwd: () => Effect.succeed(cursorRuntimeModeLimits(platform)),
        orchestrationAdapter,
        textGeneration,
        investigatesCheckout: true,
      } satisfies ProviderInstance;

      return yield* runtime.composeInstance(instance);
    }),
  };
}

export const CursorDriver = makeCursorDriver();

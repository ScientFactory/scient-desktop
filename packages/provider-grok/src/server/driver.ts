import {
  ProviderDriverKind,
  type ProviderInstanceEnvironment,
  type ServerProvider,
} from "@t3tools/contracts";
import { GrokSettings } from "../settings.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Scope from "effect/Scope";

import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeGrokTextGeneration } from "./textGeneration.ts";
import { makeGrokAdapterV2ForInstance, type GrokAdapterV2DriverEnv } from "./adapter.ts";
import type { AcpAdapterV2ApplicationBridge } from "@t3tools/provider-acp/server/adapter";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import {
  buildInitialGrokProviderSnapshot,
  checkGrokProviderStatus,
  enrichGrokSnapshot,
} from "./status.ts";
import { grokUsageReader } from "./usage.ts";
import { needsUsageAccessLimits } from "@t3tools/provider-core/server/usageLimits";
import { readGrokAccount } from "./usageLimits.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriverCreateInput,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { discoverGrokSkills } from "./skills.ts";
import {
  homebrewOwnershipFromCommandPath,
  isNixStoreCommandPath,
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilitiesResolver,
  resolveHomebrewProviderMaintenance,
  resolveMiseProviderMaintenance,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
const decodeGrokSettings = Schema.decodeSync(GrokSettings);

const DRIVER_KIND = ProviderDriverKind.make("grok");
// npm latest matches the stable channel installed by grok update.
const GROK_NPM_PACKAGE = "@xai-official/grok";
// npm 12 blocks the postinstall that moves the new binary in, yet exits 0, so allow it by env.
// Mise and Homebrew casks upgrade through their manager; `grok update` would install a second
// copy, so a cask its brew cannot vouch for stays manual, as does a Nix store install.
const UPDATE: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("resolveGrokMaintenance")(function* (context) {
    if (!context) {
      return makeManualOnlyProviderMaintenanceCapabilities({
        provider: DRIVER_KIND,
        packageName: GROK_NPM_PACKAGE,
      });
    }
    const mise = yield* resolveMiseProviderMaintenance(
      { provider: DRIVER_KIND, packageName: GROK_NPM_PACKAGE },
      { tool: "grok" },
      context,
    );
    if (mise) return mise;
    if ([context.resolvedCommandPath, context.realCommandPath].some(isNixStoreCommandPath)) {
      return makeManualOnlyProviderMaintenanceCapabilities({
        provider: DRIVER_KIND,
        packageName: GROK_NPM_PACKAGE,
        installPath: context.realCommandPath,
      });
    }
    const homebrew = homebrewOwnershipFromCommandPath(context.realCommandPath);
    // Only a cask is Grok's: a formula keg such as `node` holding an npm global is not.
    if (homebrew?.kind === "cask") {
      return (
        (yield* resolveHomebrewProviderMaintenance(
          { provider: DRIVER_KIND, packageName: GROK_NPM_PACKAGE },
          homebrew,
          context,
        )) ??
        makeManualOnlyProviderMaintenanceCapabilities({
          provider: DRIVER_KIND,
          packageName: GROK_NPM_PACKAGE,
          installPath: context.realCommandPath,
        })
      );
    }
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const name = path.basename(context.realCommandPath).toLowerCase();
    const installDir = path.dirname(context.realCommandPath);
    const installDirName = path.basename(installDir).toLowerCase();
    const home = path.dirname(installDir);
    // `grok update` installs under `$GROK_HOME`, so a script install keeps its own home even if the
    // instance sets another: `<home>/bin/grok` links into `<home>/downloads`, or on Windows is a copy
    // beside it. Only an install script creates `downloads`, so a bare `bin/grok` elsewhere is not one.
    const isScriptInstall =
      (installDirName === "downloads" && name.startsWith("grok-")) ||
      (installDirName === "bin" &&
        (/^grok-\d/.test(name) ||
          ((name === "grok" || name === "grok.exe") &&
            (yield* fileSystem
              .exists(path.join(home, "downloads"))
              .pipe(Effect.orElseSucceed(() => false))))));
    const scriptHome = isScriptInstall ? { GROK_HOME: home } : {};
    return makeProviderMaintenanceCapabilities({
      provider: DRIVER_KIND,
      packageName: GROK_NPM_PACKAGE,
      updateExecutable: context.resolvedCommandPath,
      updateArgs: ["update"],
      updateLockKey: "grok",
      platform: context.platform,
      env: {
        ...context.env,
        ...scriptHome,
        npm_config_allow_scripts: GROK_NPM_PACKAGE,
        // An npx-launched server's npm_config_user_agent outranks Grok's `[cli] installer`, steering
        // a script install to npm. The runner extends process.env; only undefined removes a key.
        npm_config_user_agent: undefined,
      },
    });
  }),
};

export type GrokDriverEnv =
  | GrokAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers;

export interface GrokRuntimeResolverInput {
  readonly instanceId: ProviderDriverCreateInput<GrokSettings>["instanceId"];
  readonly displayName: ProviderDriverCreateInput<GrokSettings>["displayName"];
  readonly accentColor?: ProviderDriverCreateInput<GrokSettings>["accentColor"];
  readonly environment: ProviderInstanceEnvironment;
  readonly enabled: boolean;
  readonly config: GrokSettings;
  readonly hostEnvironment: NodeJS.ProcessEnv;
}

/**
 * App-supplied runtime composition for Grok. The package owns protocol,
 * probing, models and skills discovery; the host can select an effective
 * managed runtime and decorate the resulting instance without importing app
 * lifecycle policy into this package.
 */
export interface GrokRuntimeResolution<Requirements = never, Extension extends object = {}> {
  readonly effectiveConfig: GrokSettings;
  readonly effectiveEnvironment: NodeJS.ProcessEnv;
  /** Called after the package stamps the canonical provider-instance identity. */
  readonly decorateSnapshot?: (snapshot: ServerProvider) => ServerProvider;
  /** Supply a host-owned maintenance policy for a selected runtime source. */
  readonly maintenanceResolver?: ProviderMaintenanceCapabilitiesResolver;
  /** App-owned ACP capabilities passed to the adapter without moving policy into this package. */
  readonly application?: AcpAdapterV2ApplicationBridge;
  /** Compose host-owned session shutdown and lifecycle actions around the package instance. */
  readonly composeInstance: (
    instance: ProviderInstance,
  ) => Effect.Effect<ProviderInstance & Extension, ProviderDriverError, Requirements>;
}

export interface GrokDriverOptions<Requirements = never, Extension extends object = {}> {
  /** App-owned ACP policy callbacks supplied at server composition time. */
  readonly application?: AcpAdapterV2ApplicationBridge;
  readonly resolveRuntime?: (
    input: GrokRuntimeResolverInput,
  ) => Effect.Effect<
    GrokRuntimeResolution<Requirements, Extension>,
    ProviderDriverError,
    Requirements
  >;
}

export interface GrokDriverFactory<
  Requirements = never,
  Extension extends object = {},
> extends ProviderDriver<GrokSettings, GrokDriverEnv | Requirements, Path.Path> {
  readonly create: (
    input: ProviderDriverCreateInput<GrokSettings>,
  ) => Effect.Effect<
    ProviderInstance & Extension,
    ProviderDriverError,
    GrokDriverEnv | Requirements | Scope.Scope
  >;
}

export function makeGrokDriver<Requirements = never, Extension extends object = {}>(
  options: GrokDriverOptions<Requirements, Extension> = {},
): GrokDriverFactory<Requirements, Extension> {
  return {
    driverKind: DRIVER_KIND,
    metadata: {
      displayName: "Grok CLI (legacy)", // SCIENT-FORK
      supportsMultipleInstances: true,
    },
    configSchema: GrokSettings,
    defaultConfig: (): GrokSettings => decodeGrokSettings({}),
    usage: grokUsageReader,
    create: Effect.fn("GrokDriver.create")(function* (input) {
      const usageAccess = input.usageAccess ?? Effect.succeed(false);
      const random = yield* SecureRandom.SecureRandom;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const httpClient = yield* HttpClient.HttpClient;
      const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const host = yield* ProviderHost.ProviderHost;
      const hostEnvironment = yield* HostProcess.Environment;
      const { cwd } = host.paths;
      const runtime: GrokRuntimeResolution<Requirements, Extension> = options.resolveRuntime
        ? yield* options.resolveRuntime({ ...input, hostEnvironment })
        : {
            effectiveConfig: { ...input.config, enabled: input.enabled },
            effectiveEnvironment: yield* mergeProviderInstanceEnvironment(
              input.environment,
              hostEnvironment,
            ),
            // The default instance has no app extension. Non-empty extension
            // types are only returned by an explicit resolver/composer.
            composeInstance: (instance: ProviderInstance) =>
              Effect.succeed(instance as ProviderInstance & Extension),
          };
      const effectiveConfig = {
        ...runtime.effectiveConfig,
        enabled: input.enabled,
      } satisfies GrokSettings;
      const effectiveEnvironment = runtime.effectiveEnvironment;
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER_KIND,
        instanceId: input.instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        instanceId: input.instanceId,
        driverKind: DRIVER_KIND,
        displayName: input.displayName,
        accentColor: input.accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      const decorateSnapshot = (snapshot: ServerProviderDraft): ServerProvider => {
        const identified = stampIdentity(snapshot);
        return runtime.decorateSnapshot?.(identified) ?? identified;
      };
      const maintenanceResolver = runtime.maintenanceResolver ?? UPDATE;
      const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
        resolveProviderMaintenanceCapabilitiesEffect(maintenanceResolver, {
          binaryPath: effectiveConfig.binaryPath,
          env: effectiveEnvironment,
          npmCacheDir: path.join(host.paths.providerStatusCacheDir, "npm"),
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      );
      const orchestrationAdapter = yield* makeGrokAdapterV2ForInstance(
        {
          ...input,
          config: effectiveConfig,
        },
        effectiveEnvironment,
        runtime.application ?? options.application,
      ).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId: input.instanceId,
              detail: "Failed to build Grok orchestration adapter.",
              cause,
            }),
        ),
      );
      const textGeneration = yield* makeGrokTextGeneration(effectiveConfig, effectiveEnvironment);

      const checkProvider = checkGrokProviderStatus(
        effectiveConfig,
        effectiveEnvironment,
        cwd,
      ).pipe(
        Effect.filterOrElse(
          (snapshot) =>
            !(
              effectiveConfig.enabled &&
              snapshot.installed &&
              snapshot.auth.status === "authenticated"
            ),
          // readGrokAccount opens Grok's auth.json, so it waits for usage access.
          (snapshot) =>
            Effect.flatMap(usageAccess, (allowed) =>
              allowed
                ? readGrokAccount(effectiveEnvironment).pipe(
                    Effect.map(({ email, usageLimits }) => ({
                      ...snapshot,
                      auth: email ? { ...snapshot.auth, email } : snapshot.auth,
                      usageLimits,
                    })),
                  )
                : Effect.map(needsUsageAccessLimits, (usageLimits) => ({
                    ...snapshot,
                    usageLimits,
                  })),
            ),
        ),
        Effect.map(decorateSnapshot),
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(SecureRandom.SecureRandom, random),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );

      // The limits-only check opens Grok's auth.json too, so it waits for usage access the same way.
      const checkUsageLimits = Effect.flatMap(usageAccess, (allowed) =>
        allowed
          ? readGrokAccount(effectiveEnvironment).pipe(
              Effect.map(({ email, usageLimits }) => ({
                usageLimits,
                ...(email ? { auth: { email } } : {}),
              })),
            )
          : Effect.map(needsUsageAccessLimits, (usageLimits) => ({ usageLimits })),
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );

      const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
      const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<GrokSettings>>({
        resolveMaintenance,
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        // Each check starts the Grok CLI four times. A ready instance is rechecked on refresh or a
        // settings change; only an unhealthy one keeps polling until it recovers.
        refreshOnInterval: (snapshot) => snapshot.status !== "ready",
        initialSnapshot: (settings) =>
          buildInitialGrokProviderSnapshot(settings.provider).pipe(Effect.map(decorateSnapshot)),
        checkProvider,
        checkUsageLimits,
        enrichSnapshot: ({ settings, snapshot: currentSnapshot, publishSnapshot }) =>
          resolveMaintenance().pipe(
            Effect.flatMap((maintenanceCapabilities) =>
              enrichGrokSnapshot({
                snapshot: currentSnapshot,
                maintenanceCapabilities,
                enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
                publishSnapshot,
              }),
            ),
            Effect.provideService(HttpClient.HttpClient, httpClient),
            Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          ),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId: input.instanceId,
              detail: `Failed to build Grok snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );
      const snapshotForCwd = (workspaceCwd: string) =>
        !effectiveConfig.enabled
          ? snapshot.getSnapshot
          : Effect.all([
              snapshot.getSnapshot,
              discoverGrokSkills(effectiveConfig, effectiveEnvironment, workspaceCwd).pipe(
                Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Effect.mapError(
                  (cause) =>
                    new ProviderDriverError({
                      driver: DRIVER_KIND,
                      instanceId: input.instanceId,
                      detail: `Failed to discover Grok skills for '${workspaceCwd}'`,
                      cause,
                    }),
                ),
              ),
            ]).pipe(Effect.map(([machineSnapshot, skills]) => ({ ...machineSnapshot, skills })));

      const instance = {
        instanceId: input.instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName: input.displayName,
        accentColor: input.accentColor,
        enabled: input.enabled,
        snapshot,
        snapshotForCwd,
        orchestrationAdapter,
        textGeneration,
      } satisfies ProviderInstance;

      return yield* runtime.composeInstance(instance);
    }),
  };
}

/** @public Upstream-compatible default for hosts without an app-owned lifecycle composition. */
export const GrokDriver = makeGrokDriver();

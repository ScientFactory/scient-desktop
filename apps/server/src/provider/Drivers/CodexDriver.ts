import { resolveProviderProbeTimeoutMs } from "@t3tools/provider-core/server/snapshotProbe";
import { CodexSettings } from "@t3tools/contracts/settings";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Signature from "effect/crypto/Signature";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type * as CodexUsageHistory from "../../usage/CodexUsageHistory.ts";
import { makeCodexTextGeneration } from "../../textGeneration/CodexTextGeneration.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ServerConfig from "../../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  codexViewedIdlePolicy,
  CodexProviderCapabilities,
  type CodexAdapterDriverEnv,
} from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
// SCIENT-FORK:START
import { beginResetDispatch, matchesCredit, type ResetAttempt } from "../expiringReset.ts";
import { codexResetCreditsToContract } from "../codexUsageLimits.ts";
// SCIENT-FORK:END
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import { resolveCodexLaunchArgs } from "../codexLaunchArgs.ts";
import {
  checkCodexProviderStatus,
  openCodexAppServerConnection,
  makeCodexAppServerHelper,
  makePendingCodexProvider,
  makeCodexSkillsProbe,
  setCodexSkillEnabled,
  probeCodexUsageLimits,
  shouldRefreshCodexProviderOnInterval,
  withCodexAppServerClient,
} from "../CodexProvider.ts";
// SCIENT-FORK:START — Scient Extensions: provider-native plugin and MCP server management.
import { makeCodexNativeInventory } from "../CodexPluginInventory.ts";
// SCIENT-FORK:END
import {
  watchDirectoryEntry,
  watchDirectoryReplacements,
} from "../../watchDirectoryReplacements.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import { applyCodexModelCatalog } from "../codexModelCatalog.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import { makeCodexConnectionActions } from "../../scient/providerLifecycle/CodexConnectionActions.ts";
import {
  codexStandInMaintenanceResolver,
  isStandInForManagedCodex,
  makeCodexManagedRuntimeResolution,
} from "../../scient/providerLifecycle/CodexManagedRuntimeActions.ts";
import { makeCodexVoiceTranscriptCorrection } from "../../scient/voice/CodexVoiceTranscriptCorrection.ts";
import { makeCodexChatGptDictation } from "../../scient/voice/CodexChatGptDictation.ts";
import type { ScientProviderDriver, ScientProviderInstance } from "../ScientProviderInstance.ts";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeManualOnlyProviderMaintenanceCapabilities,
  lookUpLatestVersion,
  makeCachedProviderMaintenanceResolution,
  makePackageManagedProviderMaintenanceResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilitiesResolver,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  codexContinuationIdentity,
  codexHomeLaunchArgs,
  codexSharedConfigChanges,
  materializeCodexShadowHome,
  resolveCodexHomeLayout,
  withCodexSqliteHome,
} from "./CodexHomeLayout.ts";
import { CODEX_SUBSCRIPTION_SHARING_UNAVAILABLE } from "../../scient/providerLifecycle/codexSubscriptionSharingPolicy.ts";

import { makeCodexCliAuth } from "../CodexCliAuth.ts";
import { codexUsageReader } from "./codexUsage.ts";
import * as CodexInstallation from "../CodexInstallation.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { enabledSkillNames } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const DRIVER_KIND = ProviderDriverKind.make("codex");
const CODEX_STANDALONE_HOME_PATTERN = /^(.*)\/packages\/standalone\//is;

function codexStandaloneHome(commandPath: string): string | null {
  // Slash replacement preserves indices; Unicode lowercasing can change the path length.
  const match = CODEX_STANDALONE_HOME_PATTERN.exec(commandPath.replaceAll("\\", "/"));
  if (!match) {
    return null;
  }
  const home = match[1]!;
  // Keep root separators: `C:` is drive-relative, and an empty home is not `/`.
  const isRoot = home === "" || /^[a-z]:$/i.test(home);
  return commandPath.slice(0, home.length + (isRoot ? 1 : 0));
}

// Standalone updates locate their install through CODEX_HOME. Account and auth-overlay
// homes can share an executable, so only the updater uses the executable's owning home.
function makeCodexMaintenanceResolver(
  sharedHomePath: string,
): ProviderMaintenanceCapabilitiesResolver {
  const resolver = makePackageManagedProviderMaintenanceResolver({
    provider: DRIVER_KIND,
    npmPackageName: "@openai/codex",
    mise: { tool: "codex" },
    nativeUpdate: {
      args: ["update"],
      isCommandPath: (commandPath) => codexStandaloneHome(commandPath) !== null,
      requiresCommandPath: true,
      env: (context) => ({
        CODEX_HOME:
          codexStandaloneHome(context.realCommandPath) ??
          codexStandaloneHome(context.resolvedCommandPath) ??
          sharedHomePath,
      }),
    },
  });
  // A managed account can reuse this PATH launcher without offering an update command.
  return {
    resolve: (context) =>
      resolver
        .resolve(context)
        .pipe(
          Effect.map((capabilities) =>
            context && capabilities.update
              ? { ...capabilities, installPath: context.resolvedCommandPath }
              : capabilities,
          ),
        ),
  };
}

// `codex update` installs this channel's release, which can lag npm's latest tag.
const CODEX_NATIVE_CHANNEL = "https://releases.openai.com/codex/channels/latest";
const CodexNativeRelease = Schema.Struct({ tag_name: Schema.String });

function withCodexNativeLatestVersion(
  capabilities: ProviderMaintenanceCapabilities,
  http: HttpClient.HttpClient,
): ProviderMaintenanceCapabilities {
  if (capabilities.update?.lockKey !== `${DRIVER_KIND}-native`) return capabilities;
  return {
    ...capabilities,
    latestVersion: null,
    latestVersionCacheKey: CODEX_NATIVE_CHANNEL,
    lookupLatestVersion: http.get(CODEX_NATIVE_CHANNEL).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(CodexNativeRelease)),
      Effect.map((release) => /^rust-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1] ?? null),
      lookUpLatestVersion,
    ),
  };
}

export type CodexDriverEnv =
  | CodexAdapterDriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | ResetCreditCoordinator.ResetCreditCoordinator
  | Digest.Digest
  | SecureRandom.SecureRandom
  | Signature.Signature
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ServerConfig.ServerConfig
  | ServerSecretStore.ServerSecretStore
  | ServerEnvironment.ServerEnvironmentIdentity
  | CodexInstallation.CodexInstallation;

/**
 * Stamp instance identity onto a `ServerProvider` snapshot produced by the
 * driver-kind-only codex helpers. Once `buildServerProvider` in
 * `providerSnapshot.ts` is widened to accept `instanceId`/`driver`, this
 * wrapper disappears.
 */
const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
    readonly runtime: NonNullable<NonNullable<ServerProvider["connection"]>["runtime"]>;
    /** The Codex home whose plugins.cache and config.toml this instance installs into. */
    readonly pluginHome: string;
  }) =>
  ({ checkFailure, ...snapshot }: ServerProviderDraft): ServerProvider => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
    pluginHomes: { codex: input.pluginHome },
    skills: snapshot.skills.map((skill) => ({ ...skill, canSetEnabled: true })),
    connection: {
      methods: snapshot.auth.required === false ? [] : ["codex_browser", "codex_device_code"],
      canDisconnect: snapshot.auth.required !== false && snapshot.auth.status === "authenticated",
      operation: null,
      runtime: input.runtime,
      ...(checkFailure === undefined ? {} : { checkFailure }),
    },
  });

export const CodexHomeParentWatcher = Context.Reference<
  (path: string, ready: Deferred.Deferred<void>) => Stream.Stream<unknown, unknown>
>("t3/provider/Drivers/CodexDriver/CodexHomeParentWatcher", {
  defaultValue: () => watchDirectoryEntry,
});

export const CodexDriver: ScientProviderDriver<
  CodexSettings,
  CodexDriverEnv,
  Path.Path | CodexUsageHistory.CodexUsageHistory | ServerConfig.ServerConfig
> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Codex",
    supportsMultipleInstances: true,
  },
  configSchema: CodexSettings,
  defaultConfig: (): CodexSettings => decodeCodexSettings({}),
  usage: codexUsageReader,
  create: Effect.fn("CodexDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    // SCIENT-FORK:START — native Codex owns credentials; subscription sharing is dormant.
    if (config.setupMode === "managed")
      return yield* new ProviderDriverError({
        driver: DRIVER_KIND,
        instanceId,
        detail: CODEX_SUBSCRIPTION_SHARING_UNAVAILABLE,
      });
    // SCIENT-FORK:END
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serverConfig = yield* ServerConfig.ServerConfig;
    const resetCreditCoordinator = yield* ResetCreditCoordinator.ResetCreditCoordinator;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const providerScope = yield* Scope.Scope;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const installation = yield* CodexInstallation.CodexInstallation;
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const currentCatalog = modelCatalog.current(DRIVER_KIND);
    const instanceEnv = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(environment, yield* HostProcess.Environment),
    );
    const environmentHome = instanceEnv.CODEX_HOME;
    const homeConfig =
      !config.homePath.trim() && environmentHome?.trim()
        ? { ...config, homePath: environmentHome }
        : config;
    const homeLayout = yield* resolveCodexHomeLayout(homeConfig);
    const processEnv = withCodexSqliteHome(homeLayout, instanceEnv);
    let login = { changed: Deferred.makeUnsafe<void>(), account: "" };
    const continuationIdentity = codexContinuationIdentity(homeLayout);
    yield* materializeCodexShadowHome(homeLayout).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: cause.message,
            cause,
          }),
      ),
    );
    const managedRuntime = yield* makeCodexManagedRuntimeResolution({
      settings: config,
      baseDir: serverConfig.baseDir,
      cwd: serverConfig.cwd,
      effectiveHomePath: homeLayout.effectiveHomePath,
      environment: processEnv,
      spawner,
      managedInstallationAllowed: serverConfig.mode === "desktop",
    });
    const stampInstance = withInstanceIdentity({
      instanceId,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
      runtime: managedRuntime.summary,
      pluginHome: homeLayout.sharedHomePath,
    });
    const stampIdentity: typeof stampInstance = (draft) => ({
      ...stampInstance(draft),
      // The vendor installer puts `codex` on PATH, so it cannot fill a custom binary path.
      setup: {
        canAuthenticate: true,
        canInstall: ["", "codex"].includes(config.binaryPath.trim()),
      },
    });
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(
        managedRuntime.effectiveBinaryPath,
        yield* HostProcess.HomeDirectory,
      ),
      homePath: homeLayout.effectiveHomePath ?? "",
      launchArgs: codexHomeLaunchArgs(pathService, homeLayout, config.launchArgs),
    } satisfies CodexSettings;
    // SCIENT-FORK:START — Scient-managed Codex runtimes are updated by Scient, not by the native
    // updater. PATH Codex standing in for the private copy still names its launcher.
    const resolveInstallation = yield* makeCachedProviderMaintenanceResolution(
      (managedRuntime.usesManagedPath
        ? Effect.succeed(
            makeManualOnlyProviderMaintenanceCapabilities({
              provider: DRIVER_KIND,
              packageName: null,
            }),
          )
        : resolveProviderMaintenanceCapabilitiesEffect(
            isStandInForManagedCodex(managedRuntime.summary)
              ? codexStandInMaintenanceResolver
              : makeCodexMaintenanceResolver(homeLayout.sharedHomePath),
            {
              binaryPath: effectiveConfig.binaryPath,
              env: processEnv,
              npmCacheDir: pathService.join(host.paths.providerStatusCacheDir, "npm"),
            },
          )
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      ),
    );
    // SCIENT-FORK:END
    const resolveMaintenance: typeof resolveInstallation = (options) =>
      resolveInstallation(options).pipe(
        Effect.map((capabilities) => withCodexNativeLatestVersion(capabilities, httpClient)),
      );

    const voiceTranscriptCorrection = yield* makeCodexVoiceTranscriptCorrection(
      effectiveConfig,
      processEnv,
    );
    // SCIENT-FORK: dictation with ChatGPT through this Codex's ChatGPT sign-in.
    const voiceDictation = makeCodexChatGptDictation({
      settings: effectiveConfig,
      cwd: serverConfig.cwd,
      environment: processEnv,
      spawner,
      http: httpClient,
    });
    const connectionActions = makeCodexConnectionActions(
      effectiveConfig,
      serverConfig.cwd,
      processEnv,
      spawner,
    );
    const skillActions = {
      setEnabled: (skill: {
        readonly name: string;
        readonly path: string;
        readonly enabled: boolean;
      }) =>
        setCodexSkillEnabled({
          binaryPath: effectiveConfig.binaryPath,
          ...(effectiveConfig.homePath ? { homePath: effectiveConfig.homePath } : {}),
          launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
          cwd: serverConfig.cwd,
          environment: processEnv,
          ...skill,
        }).pipe(
          Effect.scoped,
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((cause) => ({
            message: `Codex could not ${skill.enabled ? "enable" : "disable"} '${skill.name}'.`,
            cause,
          })),
        ),
    };
    // SCIENT-FORK:START — Scient Extensions: provider-native plugins and MCP servers: bounded
    // enrichment and generation-bound actions, owned by this instance.
    const nativeInventory = yield* makeCodexNativeInventory(
      (cwd) =>
        withCodexAppServerClient({
          binaryPath: effectiveConfig.binaryPath,
          homePath: effectiveConfig.homePath,
          launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
          cwd: cwd ?? serverConfig.cwd,
          environment: processEnv,
        }).pipe(
          Effect.map(({ client }) => client),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
      pathService.join(homeLayout.sharedHomePath, "plugins", "cache"),
    );
    // SCIENT-FORK:END

    const skillNamesByCwd = new Map<string, ReadonlySet<string>>();
    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: DRIVER_KIND,
      checksVersionAtHandshake: true,
      requiresInstallationWhileRunning: true,
      viewedIdlePolicy: () => codexViewedIdlePolicy(Deferred.await(login.changed)),
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      hasNeedsOwnTurn: true,
      loadModule: () => import("../../orchestration-v2/Adapters/CodexAdapter.ts"),
      create: ({ createCodexAdapter }) =>
        createCodexAdapter(
          {
            instanceId,
            displayName,
            accentColor,
            environment,
            enabled,
            // SCIENT-FORK: the native factory resolves the shared/auth-overlay home itself.
            config: { ...homeConfig, binaryPath: effectiveConfig.binaryPath },
          },
          {
            onUsageLimits: (update) => snapshot.applyUsageLimits(update),
            usageLogin: () => login,
            models: Effect.suspend(() => snapshot.getSnapshot).pipe(
              Effect.map((value) => value.models),
            ),
            compatibility: installation.compatibility,
            skillNamesByCwd,
          },
        ),
    });

    // Kick the TTL-gated manifest refresh in the background and classify with the in-memory
    // manifest, so a slow or hung fetch never delays the provider check.
    const checkProvider = modelCatalog.refreshInBackground.pipe(
      Effect.andThen(
        Effect.zipWith(
          checkCodexProviderStatus(effectiveConfig, undefined, processEnv).pipe(
            Effect.provideService(Scope.Scope, providerScope),
          ),
          currentCatalog,
          (draft, catalog) => stampIdentity(applyCodexModelCatalog(draft, catalog)),
          { concurrent: true },
        ),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );
    const codexHelper = yield* makeCodexAppServerHelper().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const checkUsageLimits = probeCodexUsageLimits({
      helper: codexHelper,
      codexSettings: effectiveConfig,
      environment: processEnv,
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<CodexSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      refreshOnInterval: shouldRefreshCodexProviderOnInterval,
      initialSnapshot: (settings) =>
        Effect.zipWith(
          makePendingCodexProvider(settings.provider),
          currentCatalog,
          (draft, catalog) => stampIdentity(applyCodexModelCatalog(draft, catalog)),
        ),
      checkProvider: Effect.gen(function* () {
        const checked = login;
        const provider = yield* checkProvider;
        const { email, workspaceId } = provider.auth;
        // An auth.json rewrite can renew the same login. Only trust a probe from this generation.
        if (checked === login && email && workspaceId) {
          login.account = `${email}\0${workspaceId}`;
        }
        return provider;
      }),
      checkUsageLimits,
      awaitEnrichmentOnRefresh: true,
      // SCIENT-FORK:START — Scient Extensions: beside the version advisory, the machine inventory is
      // listed after each healthy probe, off its path; a failed probe keeps the
      // last inventory without another spawn.
      enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
        Effect.all(
          [
            resolveMaintenance().pipe(
              Effect.flatMap((maintenanceCapabilities) =>
                enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenanceCapabilities, {
                  enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
                }),
              ),
              Effect.provideService(HttpClient.HttpClient, httpClient),
              Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
              Effect.flatMap((enrichedSnapshot) => publishSnapshot(enrichedSnapshot)),
            ),
            snapshot.installed && snapshot.status !== "error"
              ? nativeInventory.refresh
              : Effect.void,
          ],
          { concurrency: "unbounded", discard: true },
        ),
      // SCIENT-FORK:END
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: `Failed to build Codex snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );
    // The auth.json directory. Auth overlays use effectiveHomePath; the continuation key would
    // conflate them with shared homes.
    const accountKey = homeLayout.effectiveHomePath ?? homeLayout.sharedHomePath;
    const auth = yield* makeCodexCliAuth({
      instanceId,
      credentialKey: `codex:${accountKey}`,
      launch: {
        binaryPath: effectiveConfig.binaryPath,
        homePath: effectiveConfig.homePath,
        launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
        environment: processEnv,
      },
      onChanged: codexHelper.invalidateAll.pipe(
        Effect.andThen(snapshot.refresh),
        Effect.ignoreCause({ log: true }),
      ),
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    const textGeneration = yield* makeCodexTextGeneration(
      effectiveConfig,
      processEnv,
      snapshot.getSnapshot,
    );
    const probeSkills = yield* makeCodexSkillsProbe(codexHelper).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const snapshotForCwd = (cwd: string) =>
      !effectiveConfig.enabled
        ? snapshot.getSnapshot
        : Effect.all([
            snapshot.getSnapshot,
            probeSkills({
              binaryPath: effectiveConfig.binaryPath,
              homePath: effectiveConfig.homePath,
              launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
              cwd,
              environment: processEnv,
            }).pipe(
              Effect.timeout(resolveProviderProbeTimeoutMs("codex", 20_000, processEnv)),
              Effect.tap((skills) =>
                Effect.sync(() => skillNamesByCwd.set(cwd, enabledSkillNames(skills))),
              ),
            ),
          ]).pipe(
            Effect.map(([machineSnapshot, skills]) => ({ ...machineSnapshot, skills })),
            Effect.mapError(
              (cause) =>
                new ProviderDriverError({
                  driver: DRIVER_KIND,
                  instanceId,
                  detail: `Failed to probe Codex skills for '${cwd}'`,
                  cause,
                }),
            ),
          );

    // Redemption spends account credit; serialize by the auth.json directory, keep one idempotency key
    // until the outcome, and bound the wait so a hung app-server cannot hold the account lock.
    const consumeResetCredit = (creditId: string | undefined, attempt?: ResetAttempt) =>
      resetCreditCoordinator
        .redeem(
          accountKey,
          (idempotencyKey) =>
            Effect.gen(function* () {
              const { client } = yield* withCodexAppServerClient({
                binaryPath: effectiveConfig.binaryPath,
                homePath: effectiveConfig.homePath,
                launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
                cwd: process.cwd(),
                environment: processEnv,
              });
              // SCIENT-FORK:START — check identity and ID on the same app-server that will spend it.
              if (attempt) {
                const live = yield* client.request("account/rateLimits/read", null);
                let identity = live.accountId?.trim();
                if (!identity) {
                  const { account } = yield* client.request("account/read", {});
                  if (account?.type === "chatgpt") identity = account.email?.trim();
                }
                if (
                  !creditId ||
                  creditId !== attempt.credit.creditId ||
                  identity !== attempt.accountId ||
                  !matchesCredit(
                    attempt,
                    codexResetCreditsToContract(live.rateLimitResetCredits),
                  ) ||
                  !(yield* beginResetDispatch(attempt))
                )
                  return "noCredit" as const;
              }
              // SCIENT-FORK:END
              const response = yield* client.request("account/rateLimitResetCredit/consume", {
                ...(creditId ? { creditId } : {}), // SCIENT-FORK
                idempotencyKey,
              });
              return response.outcome;
            }).pipe(Effect.scoped, Effect.timeout("20 seconds")),
          undefined,
          attempt?.requestId, // SCIENT-FORK
        )
        .pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail: "Codex could not redeem the reset credit.",
                cause,
              }),
          ),
          Effect.tap((outcome) =>
            attempt
              ? Effect.void
              : ResetCreditCoordinator.refreshAfterRedemption({
                  outcome,
                  getSnapshot: snapshot.getSnapshot,
                  refresh: snapshot.refresh,
                }).pipe(
                  Effect.filterOrFail(
                    (confirmed) => confirmed,
                    () =>
                      new ProviderDriverError({
                        driver: DRIVER_KIND,
                        instanceId,
                        detail:
                          "The reset was applied, but Codex could not confirm the new limits. Refresh to check.",
                      }),
                  ),
                ),
          ),
        );

    // `codex login` and `codex logout` rewrite auth.json outside T3.
    // A running app-server can keep using the previous login after auth.json changes.
    const invalidateLogin = Effect.sync(() => {
      const previous = login.changed;
      login = { changed: Deferred.makeUnsafe<void>(), account: "" };
      Deferred.doneUnsafe(previous, Exit.void);
    });
    // A missing home cannot be watched, so wait for it, watch it, and recheck once that watch
    // is ready: a login written before then produces no event.
    const homeFileChanges = (
      recheckWhenReady: boolean,
    ): Stream.Stream<void, PlatformError.PlatformError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ready = yield* Deferred.make<void>();
          const changes = fileSystem
            .watch(accountKey, { onReady: () => Deferred.doneUnsafe(ready, Exit.void) })
            .pipe(
              Stream.map((event) => pathService.basename(event.path)),
              Stream.filter((name) => name === "auth.json" || name === "config.toml"),
              Stream.mapEffect((name) => (name === "auth.json" ? invalidateLogin : Effect.void)),
            );
          return recheckWhenReady
            ? Stream.merge(
                changes,
                Stream.fromEffect(Deferred.await(ready).pipe(Effect.andThen(invalidateLogin))),
              )
            : changes;
        }),
      ).pipe(
        Stream.catchReason("PlatformError", "NotFound", () =>
          Stream.fromEffect(
            fileSystem
              .exists(accountKey)
              .pipe(Effect.repeat({ until: Boolean, schedule: Schedule.spaced("1 second") })),
          ).pipe(Stream.drain, Stream.concat(Stream.suspend(() => homeFileChanges(true)))),
        ),
      );
    const watchHomeParent = yield* CodexHomeParentWatcher;
    // A watch follows the folder it opened, so when the home is replaced, watch the new one.
    let homeWatched = false;
    const homeChanges = watchDirectoryReplacements(
      (ready) => watchHomeParent(pathService.resolve(accountKey), ready),
      Stream.suspend(() => {
        const replaced = homeWatched;
        homeWatched = true;
        return homeFileChanges(replaced).pipe(Stream.ignoreCause({ log: true }));
      }),
    );
    // SCIENT-FORK:START — the registry verifies a sign-in saved outside Scient before dropping
    // Reconnect; the file's own time tells a sign-in saved after a failure from one before it.
    const credentialChanges = yield* PubSub.unbounded<{ readonly changedAt: number }>();
    const authSavedAt = fileSystem.stat(pathService.join(accountKey, "auth.json")).pipe(
      Effect.map((info) => Option.map(info.mtime, (mtime) => mtime.getTime())),
      Effect.orElseSucceed(() => Option.none<number>()),
    );
    // SCIENT-FORK:END
    if (effectiveConfig.enabled) {
      // A shared config created after overlay setup has no link yet. Only add the
      // missing file before debouncing both events. Leave local files and live locks alone.
      const linkSharedConfig = Effect.gen(function* () {
        const shared = pathService.join(homeLayout.sharedHomePath, "config.toml");
        const local = pathService.join(accountKey, "config.toml");
        if ((yield* fileSystem.exists(local)) || !(yield* fileSystem.exists(shared))) return;
        yield* fileSystem
          .symlink(shared, local)
          .pipe(Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void));
      }).pipe(Effect.ignoreCause({ log: true }));
      const changes =
        homeLayout.mode === "authOverlay"
          ? Stream.merge(
              homeChanges,
              codexSharedConfigChanges(homeLayout).pipe(Stream.tap(() => linkSharedConfig)),
            )
          : homeChanges;
      let helperLogin = login;
      yield* changes.pipe(
        Stream.debounce(Duration.millis(250)),
        Stream.runForEach(() =>
          Effect.suspend(() => {
            // A config edit leaves the warm helper usable; only a new login replaces it.
            if (helperLogin === login) return snapshot.refresh;
            helperLogin = login;
            return codexHelper.invalidateAll.pipe(Effect.andThen(snapshot.refresh));
          }).pipe(
            Effect.ignoreCause({ log: true }),
            // SCIENT-FORK: tell the registry when the sign-in was saved.
            Effect.andThen(authSavedAt),
            Effect.flatMap(
              Option.match({
                // A removed auth.json is a sign-out, which ends no failure.
                onNone: () => Effect.void,
                onSome: (changedAt) => PubSub.publish(credentialChanges, { changedAt }),
              }),
            ),
          ),
        ),
        Effect.ignoreCause({ log: true }),
        Effect.forkScoped,
      );
    }
    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      snapshotForCwd,
      consumeResetCredit,
      consumeExpiringReset: (attempt) => consumeResetCredit(attempt.credit.creditId, attempt), // SCIENT-FORK
      auth,
      invalidateCaches: codexHelper.invalidateAll,
      // On Windows the idle helper locks the executable the updater must replace.
      beforeUpdate: codexHelper.invalidateAll,
      orchestrationAdapter,
      textGeneration,
      voiceTranscriptCorrection,
      voiceDictation,
      openCodexConnection: (cwd) =>
        openCodexAppServerConnection({
          binaryPath: effectiveConfig.binaryPath,
          homePath: effectiveConfig.homePath,
          launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
          cwd,
          environment: processEnv,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
      connectionActions,
      managedRuntimeActions: managedRuntime.actions,
      skillActions,
      // SCIENT-FORK:START — Scient Extensions: provider-native plugins and MCP servers.
      pluginActions: nativeInventory.actions,
      nativeInventoryChanges: nativeInventory.reports,
      credentialChanges: Stream.fromPubSub(credentialChanges),
      workspaceInventory: nativeInventory.workspace,
      // SCIENT-FORK:END
      investigatesCheckout: true,
    } satisfies ScientProviderInstance;
  }),
};

import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as Cache from "effect/Cache";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
// SCIENT-FORK:START — Scient Extensions: live-session provider-native inventory.
import * as PubSub from "effect/PubSub";
// SCIENT-FORK:END
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  applyUsageLimitsUpdate,
  makeUnavailableUsageLimits,
  usageCredentialKeys,
} from "@t3tools/provider-core/server/usageLimits";

import { makeClaudeTextGeneration } from "../../textGeneration/ClaudeTextGeneration.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ServerConfig from "../../config.ts";
// SCIENT-FORK:START — assisted account flows and their capability-cache invalidation.
import {
  assistedClaudeConnectionMethods,
  makeClaudeInstanceConnectionActions,
} from "../../scient/providerLifecycle/ClaudeConnectionActions.ts";
export { assistedClaudeConnectionMethods } from "../../scient/providerLifecycle/ClaudeConnectionActions.ts";
// SCIENT-FORK:END
import { makeClaudeManagedRuntimeResolution } from "../../scient/providerLifecycle/ClaudeManagedRuntimeActions.ts";
import { makeClaudeVoiceTranscriptCorrection } from "../../scient/voice/ClaudeVoiceTranscriptCorrection.ts";
import type { ScientProviderDriver, ScientProviderInstance } from "../ScientProviderInstance.ts";
// SCIENT-FORK:START — Scient Extensions: live-session provider-native inventory.
import { makeSharedPluginStore } from "../../scient/extensions/SharedPluginStore.ts";
import {
  readClaudeInstalledPlugins,
  uninstallClaudePlugin,
} from "../../scient/extensions/ClaudeInstalledPlugins.ts";
import { runProviderPluginCommand } from "../../scient/extensions/ProviderPluginCommand.ts";
import { resolveClaudeSdkExecutablePath } from "./ClaudeExecutable.ts";
import { nextInventoryReadSequence } from "../ProviderNativeInventory.ts";
import {
  makeClaudeAccountInventoryRefresh,
  probeClaudeAccountServers,
} from "../../scient/extensions/ClaudeAccountInventory.ts";
import * as Deferred from "effect/Deferred";
import type { ProviderPluginActions } from "../ScientProviderInstanceSeams.ts";
import type { ProviderNativeInventory } from "../ScientProviderInstanceSeams.ts";
// SCIENT-FORK:END
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  ClaudeAgentSdkQueryRunnerError,
  ClaudeProviderCapabilities,
  type ClaudeAdapterDriverEnv,
} from "../../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { claudeUsageReader } from "./claudeUsage.ts";
import { makeClaudeScopedLimitNames, recordClaudeUsageResponse } from "../claudeUsageLimits.ts";
import * as Digest from "effect/crypto/Digest";
import { creditRedeemRequestId, type ResetAttempt } from "../expiringReset.ts"; // SCIENT-FORK
import * as ClaudeResetCredits from "../claudeResetCredits.ts";
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import {
  checkClaudeProviderStatus,
  makePendingClaudeProvider,
  probeClaudeCapabilities,
  readClaudeLaunchArgProbeSettings,
  probeClaudeWorkspaceSnapshot,
  type ClaudeCapabilitiesProbe,
  usesOauthToken,
} from "../ClaudeProvider.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import {
  resolveClaudeModelCatalog,
  scopeClaudeUpgradeMessageToChannel,
} from "../ClaudeModelCatalog.ts";
import {
  makeClaudeCodeModelRoutes,
  resolveClaudeModelSettingsKey,
} from "../ClaudeCodeModelRoutes.ts";
import { defaultProviderContinuationIdentity } from "@t3tools/provider-core/server/driver";
// SCIENT-FORK:START — identity stamp carries assisted connection and runtime state.
import { withConnectionInstanceIdentity } from "./scientInstanceIdentity.ts";
// SCIENT-FORK:END
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeManualOnlyProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  makeClaudeCapabilitiesCacheKey,
  makeClaudeContinuationGroupKey,
  makeClaudeCredentialKey,
  makeClaudeEnvironment,
  mergeClaudeProcessEnvironment,
  readClaudeProjectOAuthToken,
  resolveClaudeHomePath,
} from "./ClaudeHome.ts";
import { makeClaudeAuth } from "../ClaudeAuth.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { makeClaudeMaintenanceResolution } from "./ClaudeMaintenance.ts";
import {
  claudeLaunchArgSettingsScope,
  claudeSettingSources,
  readClaudeLaunchArgSettings,
  readClaudeSettingsEnv,
  setClaudeSkillEnabled,
} from "./ClaudeSkills.ts";
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const DRIVER_KIND = ProviderDriverKind.make("claudeAgent");
const CAPABILITIES_PROBE_TTL = Duration.minutes(5);

const withoutUsage = (capabilities: ClaudeCapabilitiesProbe): ClaudeCapabilitiesProbe => {
  const result = { ...capabilities };
  delete result.usage;
  return result;
};

export type ClaudeDriverEnv =
  | ClaudeAdapterDriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | ResetCreditCoordinator.ResetCreditCoordinator
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ServerConfig.ServerConfig;

export const ClaudeDriver: ScientProviderDriver<ClaudeSettings, ClaudeDriverEnv, Path.Path> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Claude",
    supportsMultipleInstances: true,
  },
  configSchema: ClaudeSettings,
  defaultConfig: (): ClaudeSettings => decodeClaudeSettings({}),
  usage: claudeUsageReader,
  create: Effect.fn("ClaudeDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    usageAccess = Effect.succeed(false),
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    // Instance-level probes are not tied to a project, so they run in the
    // server's own state dir. The server cwd is $HOME in packaged desktop
    // builds, and `claude` wrappers that scope themselves to their cwd refuse
    // to run there. Workspace probes use the thread cwd via `snapshotForCwd`.
    const serverConfig = yield* ServerConfig.ServerConfig;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const resetCreditCoordinator = yield* ResetCreditCoordinator.ResetCreditCoordinator;
    const catalogService = yield* ModelCatalog.ModelCatalog;
    const modelCatalog = catalogService
      .current(DRIVER_KIND)
      .pipe(Effect.map(resolveClaudeModelCatalog));
    const processEnv = yield* mergeClaudeProcessEnvironment(
      { ...config, enabled },
      environment,
      process.env,
    );
    const fallbackContinuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const managedRuntime = yield* makeClaudeManagedRuntimeResolution({
      settings: config,
      baseDir: serverConfig.baseDir,
      environment: processEnv,
      spawner,
      managedInstallationAllowed: serverConfig.mode === "desktop",
    });
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(managedRuntime.effectiveBinaryPath, homeDirectory),
    } satisfies ClaudeSettings;
    const effectiveProcessEnv = managedRuntime.usesManagedPath
      ? { ...processEnv, DISABLE_UPDATES: "1" }
      : processEnv;
    const connectionMethods = assistedClaudeConnectionMethods(effectiveProcessEnv);
    // SCIENT-FORK:START — Scient updates its managed runtime itself (manual-only here); a Claude
    // the user installed keeps T3's resolution: npm, Homebrew or the native release feed.
    const resolveMaintenance = managedRuntime.usesManagedPath
      ? () =>
          Effect.succeed(
            makeManualOnlyProviderMaintenanceCapabilities({
              provider: DRIVER_KIND,
              packageName: null,
            }),
          )
      : yield* makeClaudeMaintenanceResolution({
          binaryPath: effectiveConfig.binaryPath,
          env: effectiveProcessEnv,
          npmCacheDir: path.join(host.paths.providerStatusCacheDir, "npm"),
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HttpClient.HttpClient, httpClient),
        );
    // SCIENT-FORK:END
    const continuationGroupKey = yield* makeClaudeContinuationGroupKey(effectiveConfig, processEnv);
    const credentialKey = yield* makeClaudeCredentialKey(effectiveConfig, processEnv);
    const configDir = yield* resolveClaudeHomePath(effectiveConfig, processEnv);
    const platform = yield* HostProcess.Platform;
    const savedLoginKey = platform === "darwin" ? configDir : credentialKey;
    const accountConfigPath = yield* ClaudeResetCredits.claudeAccountConfigPath(
      effectiveConfig.homePath.trim() || processEnv.CLAUDE_CONFIG_DIR?.trim()
        ? configDir
        : undefined,
    );
    const stampInstanceIdentity = withConnectionInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey,
      runtime: managedRuntime.summary,
      connectionMethods,
    });
    // The vendor install script puts `claude` where the default binary path finds it.
    const canInstall = ["", "claude"].includes(config.binaryPath.trim());
    const stampIdentity = (provider: Parameters<typeof stampInstanceIdentity>[0]) => ({
      ...stampInstanceIdentity(provider),
      setup: { canAuthenticate: true, canInstall },
    });

    const scopedLimitNames = yield* makeClaudeScopedLimitNames;
    // SCIENT-FORK:START — Scient Extensions: plugins and MCP servers Claude reports in each live
    // session's `system/init` and turn end, published by the provider registry.
    const nativeInventory = yield* Effect.acquireRelease(
      PubSub.unbounded<ProviderNativeInventory>({ replay: 1 }),
      PubSub.shutdown,
    );
    // Only MCP servers are merged (session reports omit account connectors); every
    // report keeps its own fields and sequence so the registry orders it correctly.
    const mcpServersState = yield* Ref.make<ProviderNativeInventory["mcpServers"]>([]);
    const publishInventory = (incoming: ProviderNativeInventory, accountOnly = false) => {
      const reported = incoming.mcpServers;
      return (
        reported
          ? Ref.modify(mcpServersState, (current = []) => {
              const mcpServers = [
                ...current.filter((server) =>
                  accountOnly
                    ? server.scope !== "claudeai"
                    : server.scope === "claudeai" &&
                      !reported.some((entry) => entry.scope === "claudeai"),
                ),
                ...reported,
              ];
              return [{ ...incoming, mcpServers }, mcpServers] as const;
            })
          : Effect.succeed(incoming)
      ).pipe(
        Effect.flatMap((report) => PubSub.publish(nativeInventory, report)),
        Effect.asVoid,
      );
    };
    // SCIENT-FORK:END
    // The SDK's user source is the host's home, not a custom one; same rule as the adapter.
    const customHome =
      effectiveConfig.homePath.trim().length > 0 ||
      processEnv.CLAUDE_CONFIG_DIR !== (yield* HostProcess.Environment).CLAUDE_CONFIG_DIR;
    // Only a successful probe records routes, so a failed one never sends turns back to slugs
    // the backend rejects.
    const modelRoutes = yield* makeClaudeCodeModelRoutes(
      (cwd) =>
        resolveClaudeModelSettingsKey(
          customHome ? ["project", "local"] : ["user", "project", "local"],
          cwd,
        ).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      serverConfig.stateDir,
    );
    // Retain reports until the registry subscribes; end its listener on teardown.
    const workspaceRescans = yield* Queue.unbounded<string, Cause.Done>();
    yield* Effect.addFinalizer(() => Queue.end(workspaceRescans));
    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: DRIVER_KIND,
      hasNeedsOwnTurn: true,
      hasReadSteers: true,
      // A restart drops the state of stdio MCP servers, and can miss the prompt cache behind a
      // gateway. A running Claude follows external logins itself, so nothing invalidates it.
      viewedIdlePolicy: () => ({ timeoutMs: 8 * 60 * 1000, invalidated: Effect.never }),
      getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      loadModule: () => import("../../orchestration-v2/Adapters/ClaudeAdapter.ts"),
      create: ({ createClaudeAdapter }) =>
        createClaudeAdapter(
          {
            instanceId,
            displayName,
            accentColor,
            environment: managedRuntime.usesManagedPath
              ? [...environment, { name: "DISABLE_UPDATES", value: "1", sensitive: false }]
              : environment,
            enabled,
            config: effectiveConfig,
          },
          {
            scopedLimitNames,
            // Untraced: each live usage tick already runs inside the query's message handler.
            onUsageLimits: Effect.fnUntraced(function* (update, cwd, isCurrent) {
              const key = cwd ? yield* workspaceTokenKey(cwd) : undefined;
              if (!(yield* isCurrent(key))) return;
              if (key) {
                const scoped = yield* Cache.get(workspaceLimits, key);
                yield* Ref.update(scoped, (previous) =>
                  applyUsageLimitsUpdate({ previous, update, checkedAt: update.checkedAt }),
                );
                return;
              }
              const current = yield* snapshot.getSnapshot;
              if (!(yield* isCurrent(usageCredentialKeys.get(current.auth) ?? null))) return;
              yield* snapshot.applyUsageLimits(update);
            }),
            captureUsageLogin: (launchToken) =>
              tokenHash(
                launchToken === undefined ? undefined : { CLAUDE_CODE_OAUTH_TOKEN: launchToken },
              ).pipe(
                Effect.map(
                  (launched) => (key?: string | null) =>
                    key === undefined
                      ? readOauthTokenHash.pipe(Effect.map((current) => launched === current))
                      : Effect.succeed(
                          launched
                            ? key === `token:${launched}`
                            : key === null || key === savedLoginKey,
                        ),
                ),
              ),
            onSessionInit: (cwd) => Queue.offer(workspaceRescans, cwd).pipe(Effect.asVoid),
            modelCatalog,
            routeModelCatalog: modelRoutes.route,
            // SCIENT-FORK:START — live-session provider-native inventory.
            onNativeInventory: (inventory) => publishInventory(inventory),
            // SCIENT-FORK:END
          },
        ),
    });
    const textGeneration = yield* makeClaudeTextGeneration(
      effectiveConfig,
      effectiveProcessEnv,
      modelCatalog,
      modelRoutes.route,
    );
    const voiceTranscriptCorrection = yield* makeClaudeVoiceTranscriptCorrection(
      effectiveConfig,
      effectiveProcessEnv,
      modelCatalog,
    );

    const digest = yield* Digest.Digest;
    // Untraced: readClaudeSettingsEnv already traces the lookup. Keep credentials out of spans.
    const tokenHash = Effect.fnUntraced(
      function* (launchArgEnv: unknown) {
        const settingsEnv = yield* readClaudeSettingsEnv(
          effectiveConfig,
          undefined,
          processEnv,
          launchArgEnv,
        );
        const settingsToken = settingsEnv.CLAUDE_CODE_OAUTH_TOKEN;
        const token = (
          typeof settingsToken === "string" ? settingsToken : processEnv.CLAUDE_CODE_OAUTH_TOKEN
        )?.trim();
        return token
          ? yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(token))
          : undefined;
      },
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    // Claude Code lets a token in its settings replace the process one, and the settings can change
    // while the server runs. Compare the query's launch token with the current settings on a report.
    const settingsScope = yield* claudeLaunchArgSettingsScope(effectiveConfig);
    const settingSources = claudeSettingSources(effectiveConfig.launchArgs);
    const launchSettings = (cwd: string | null) =>
      readClaudeLaunchArgSettings({
        settings: effectiveConfig,
        cwd,
        fileSystem,
        path,
      }).pipe(Effect.orElseSucceed(() => undefined));
    const readOauthTokenHash = Effect.gen(function* () {
      if (!effectiveConfig.enabled) return undefined;
      const settings = settingsScope === "instance" ? yield* launchSettings(null) : undefined;
      return yield* tokenHash(settings?.env);
    });
    const workspaceTokenKey = Effect.fn("ClaudeDriver.workspaceTokenKey")(function* (cwd: string) {
      if (!effectiveConfig.enabled) return undefined;
      const settings = settingsScope ? yield* launchSettings(cwd) : undefined;
      const launchToken = settings?.env?.CLAUDE_CODE_OAUTH_TOKEN;
      if (typeof launchToken === "string" && settingsScope === "instance") return undefined;
      const token =
        typeof launchToken === "string"
          ? launchToken
          : yield* readClaudeProjectOAuthToken(cwd, fileSystem, path, settingSources);
      if (token === undefined) return undefined;
      const hash = yield* tokenHash({ CLAUDE_CODE_OAUTH_TOKEN: token });
      if (hash) return `token:${hash}`;
      // An empty override clears the instance token. Keep the saved login's reports off that token.
      return (yield* readOauthTokenHash) ? savedLoginKey : undefined;
    });
    // A project token's streamed windows cannot be published as the machine login's limits.
    const workspaceLimits = yield* Cache.make({
      capacity: 64,
      lookup: (_key: string) => Ref.make<ServerProvider["usageLimits"]>(undefined),
    });
    const workspaceUsage = Effect.fn("ClaudeDriver.workspaceUsage")(function* (cwd: string) {
      const key = yield* workspaceTokenKey(cwd);
      if (!key) return undefined;
      return { key, usageLimits: yield* Ref.get(yield* Cache.get(workspaceLimits, key)) };
    });
    // The probe must use the same launch settings as the credential recorded on its result.
    const readProbeCredential = Effect.gen(function* () {
      if (!effectiveConfig.enabled) return { key: undefined, launch: undefined };
      const launch = yield* readClaudeLaunchArgProbeSettings(
        effectiveConfig,
        serverConfig.stateDir,
      );
      const hash = yield* tokenHash(launch.authEnv);
      return { key: hash ? `token:${hash}` : undefined, launch };
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    let credential = yield* readProbeCredential;
    const stampCredential = (provider: ServerProvider) => {
      if (credential.key) usageCredentialKeys.set(provider.auth, credential.key);
      return provider;
    };
    // The organization ID comes from Claude's sign-in file, which T3 reads only with usage access.
    // A token overrides that sign-in, so the file's organization is not the token's.
    const readOrganizationId = Effect.fnUntraced(function* (
      capabilities: Pick<ClaudeCapabilitiesProbe, "tokenSource">,
    ) {
      if (!(yield* usageAccess) || usesOauthToken(capabilities)) return undefined;
      return yield* ClaudeResetCredits.readClaudeOrganizationId(accountConfigPath);
    });
    // Per-instance capabilities cache: keyed on binary + resolved HOME so
    // account-specific probes never share auth metadata across instances.
    // A transient miss may reuse the last account once, but its usage windows keep their age.
    const lastGoodCapabilities = yield* Ref.make<ClaudeCapabilitiesProbe | undefined>(undefined);
    // SCIENT-FORK:START — account connectors are probed only by Extensions, never health refreshes.
    const retired = yield* Deferred.make<void>();
    yield* Effect.addFinalizer(() => Deferred.succeed(retired, undefined));
    const refreshInventory = yield* makeClaudeAccountInventoryRefresh(
      Effect.suspend(() => resolveCapabilities).pipe(Effect.orElseSucceed(() => undefined)),
      probeClaudeAccountServers(effectiveConfig, effectiveProcessEnv, serverConfig.stateDir).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
      (mcpServers) => publishInventory({ mcpServers }, true),
    );
    const unsupported = Effect.fail({ message: "Claude manages this operation itself." });
    const listPlugins: ProviderPluginActions["listPlugins"] = Effect.fn("ClaudeDriver.listPlugins")(
      function* ({ cwd }: { readonly cwd?: string | undefined }) {
        const sequence = yield* nextInventoryReadSequence;
        const plugins = yield* readClaudeInstalledPlugins(configDir, cwd, true);
        return { plugins, sequence };
      },
      Effect.provideService(Path.Path, path),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.mapError(() => ({ message: "Could not read Claude Code’s installed plugins." })),
    );
    const runPluginCommand = Effect.fn("ClaudeDriver.runPluginCommand")(
      function* (args: ReadonlyArray<string>) {
        const executable = yield* resolveClaudeSdkExecutablePath(
          effectiveConfig.binaryPath,
          effectiveProcessEnv,
        );
        return yield* runProviderPluginCommand(
          executable,
          { ...effectiveProcessEnv, CLAUDE_CONFIG_DIR: configDir },
          serverConfig.stateDir,
          args,
        );
      },
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(Path.Path, path),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
    const store = yield* makeSharedPluginStore({
      kind: "claude",
      claudeHome: configDir,
      installed: () => listPlugins({}),
      run: runPluginCommand,
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const pluginActions: ProviderPluginActions = {
      store,
      refreshInventory: (input) =>
        listPlugins({}).pipe(
          Effect.tap((listing) => publishInventory(listing)),
          Effect.andThen(refreshInventory(input)),
        ),
      listPlugins,
      readMcpServer: () => unsupported,
      uninstall: (input) => uninstallClaudePlugin(listPlugins, runPluginCommand, input),
      startMcpSignIn: () => unsupported,
      isRetired: Deferred.isDone(retired),
      whenRetired: Deferred.await(retired),
    };
    // SCIENT-FORK:END
    const capabilitiesProbeCache = yield* Cache.makeWith(
      () =>
        probeClaudeCapabilities(
          effectiveConfig,
          effectiveProcessEnv,
          serverConfig.stateDir,
          true,
          credential.launch,
        ).pipe(
          Effect.flatMap((capabilities) =>
            readOrganizationId(capabilities).pipe(
              Effect.map((workspaceId) => ({
                _tag: "fresh" as const,
                capabilities:
                  workspaceId === undefined ? capabilities : { ...capabilities, workspaceId },
              })),
            ),
          ),
          Effect.tap(({ capabilities }) =>
            Ref.set(lastGoodCapabilities, capabilities).pipe(
              Effect.andThen(modelRoutes.record(capabilities.models ?? [])),
            ),
          ),
          Effect.ensuring(modelRoutes.settle),
          Effect.catch((error) =>
            Ref.getAndSet(lastGoodCapabilities, undefined).pipe(
              Effect.flatMap((capabilities) =>
                capabilities === undefined
                  ? Effect.fail(error)
                  : readOrganizationId(capabilities).pipe(
                      Effect.flatMap((workspaceId) =>
                        workspaceId === capabilities.workspaceId
                          ? Effect.succeed({
                              _tag: "fallback" as const,
                              capabilities: withoutUsage(capabilities),
                            })
                          : Effect.fail(error),
                      ),
                    ),
              ),
            ),
          ),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      {
        capacity: 1,
        timeToLive: (exit) =>
          // Only fresh usage earns the TTL; failures, fallbacks and usage-less probes retry.
          Exit.isSuccess(exit) &&
          exit.value._tag === "fresh" &&
          exit.value.capabilities.usage !== undefined
            ? CAPABILITIES_PROBE_TTL
            : Duration.zero,
      },
    );
    const capabilitiesCacheKey = yield* makeClaudeCapabilitiesCacheKey(
      effectiveConfig,
      serverConfig.stateDir,
      effectiveProcessEnv,
    );
    const connectionActions = yield* makeClaudeInstanceConnectionActions({
      connectionMethods,
      settings: effectiveConfig,
      environment: effectiveProcessEnv,
      spawner,
      // Probes are cached per usage-access answer; a sign-in change drops both.
      invalidateCapabilities: Cache.invalidateAll(capabilitiesProbeCache),
    });
    // A probe holds the organization ID only if access was allowed, so a changed answer probes again.
    const resolveCapabilities = usageAccess.pipe(
      Effect.flatMap((allowed) =>
        Cache.get(capabilitiesProbeCache, `${capabilitiesCacheKey}\0${allowed}`),
      ),
      Effect.map((result) => result.capabilities),
    );

    const checkProvider = readProbeCredential.pipe(
      Effect.tap(
        Effect.fnUntraced(function* (next) {
          if (next.key !== credential.key) {
            yield* Ref.set(lastGoodCapabilities, undefined);
            yield* Cache.invalidateAll(capabilitiesProbeCache);
          }
          credential = next;
        }),
      ),
      Effect.andThen(catalogService.refreshInBackground),
      Effect.andThen(
        modelCatalog.pipe(
          Effect.flatMap((catalog) =>
            checkClaudeProviderStatus(
              effectiveConfig,
              () => resolveCapabilities,
              effectiveProcessEnv,
              serverConfig.stateDir,
              catalog,
              scopedLimitNames,
              // Reset credits need Claude's sign-in token, which T3 reads only with usage access.
              (version) =>
                usageAccess.pipe(
                  Effect.flatMap((allowed) =>
                    allowed
                      ? ClaudeResetCredits.readClaudeResetCredits(configDir, version)
                      : Effect.undefined,
                  ),
                  Effect.provideService(HttpClient.HttpClient, httpClient),
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, path),
                ),
            ),
          ),
          Effect.tap((provider) =>
            provider.auth.status === "unauthenticated"
              ? Cache.invalidateAll(capabilitiesProbeCache)
              : Effect.void,
          ),
          // SCIENT-FORK:START — account app access requires verified first-party subscription auth.
          Effect.flatMap((provider) =>
            Ref.get(lastGoodCapabilities).pipe(
              Effect.map((account) => ({
                ...provider,
                pluginHomes: { claude: configDir },
                accountAppsAvailable:
                  provider.auth.status === "authenticated" &&
                  account?.apiProvider === "firstParty" &&
                  Boolean(account.subscriptionType),
              })),
            ),
          ),
          // SCIENT-FORK:END
          Effect.map(stampIdentity),
          Effect.map(stampCredential),
        ),
      ),
      // Disabled checks never reach the probe; failed version checks and interruption stop it early.
      Effect.ensuring(modelRoutes.settle),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    let currentProvider: ScientProviderInstance["snapshot"] | undefined;
    const checkUsageLimits = Effect.gen(function* () {
      if (!effectiveConfig.enabled || !currentProvider) return undefined;
      const current = yield* currentProvider.getSnapshot;
      const reading = yield* readProbeCredential;
      if (reading.key !== usageCredentialKeys.get(current.auth)) {
        // A usage-only merge would retain the previous login and its reset credits.
        yield* currentProvider.refresh;
        return undefined;
      }
      const version = current.version ?? undefined;
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const probed = yield* probeClaudeCapabilities(
        effectiveConfig,
        effectiveProcessEnv,
        serverConfig.stateDir,
        "usageOnly",
        reading.launch,
      ).pipe(Effect.result);
      if (probed._tag === "Failure") {
        return makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" });
      }
      const capabilities = probed.success;
      const usesSavedOAuth =
        Boolean(capabilities.subscriptionType) &&
        !capabilities.apiKeySource &&
        !effectiveProcessEnv.CLAUDE_CODE_OAUTH_TOKEN?.trim() &&
        !usesOauthToken(capabilities);
      const workspaceId = usesSavedOAuth ? yield* readOrganizationId(capabilities) : undefined;
      const auth =
        capabilities.email || workspaceId
          ? {
              ...(capabilities.email ? { email: capabilities.email } : {}),
              ...(workspaceId ? { workspaceId } : {}),
            }
          : undefined;
      const switchedAccount =
        (capabilities.email !== undefined &&
          current.auth.email !== undefined &&
          capabilities.email.toLowerCase() !== current.auth.email.toLowerCase()) ||
        (workspaceId !== undefined &&
          current.auth.workspaceId !== undefined &&
          workspaceId !== current.auth.workspaceId);
      if (switchedAccount) {
        yield* Ref.set(lastGoodCapabilities, undefined);
        yield* Cache.invalidateAll(capabilitiesProbeCache);
      }
      if (!capabilities.usage) {
        return {
          usageLimits: makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" }),
          ...(auth ? { auth } : {}),
        };
      }
      const usageLimits = yield* recordClaudeUsageResponse(scopedLimitNames, {
        response: capabilities.usage,
        checkedAt: capabilities.usageCheckedAt ?? checkedAt,
      });
      // Reset credits need Claude's sign-in token, which T3 reads only with usage access.
      const resetCredits =
        usesSavedOAuth && !usageLimits.unavailable && version && (yield* usageAccess)
          ? yield* ClaudeResetCredits.readClaudeResetCredits(configDir, version)
          : undefined;
      return {
        usageLimits: resetCredits ? { ...usageLimits, resetCredits } : usageLimits,
        ...(auth ? { auth } : {}),
      };
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<ClaudeSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        modelCatalog.pipe(
          Effect.flatMap((catalog) => makePendingClaudeProvider(settings.provider, catalog)),
          Effect.map(stampIdentity),
          Effect.map(stampCredential),
        ),
      checkProvider,
      checkUsageLimits,
      invalidateUsageCache: Cache.invalidateAll(capabilitiesProbeCache),
      awaitEnrichmentOnRefresh: true,
      // Counted from creation, the first check would land before the startup usage reading expires.
      delayFirstInterval: true,
      enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenanceCapabilities) =>
            enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenanceCapabilities, {
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
            }),
          ),
          Effect.zipWith(modelCatalog, (enrichedSnapshot, catalog) =>
            scopeClaudeUpgradeMessageToChannel(catalog, enrichedSnapshot),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap((enrichedSnapshot) => publishSnapshot(enrichedSnapshot)),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: `Failed to build Claude snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );
    currentProvider = snapshot;

    const skillActions = {
      setEnabled: (skill: {
        readonly name: string;
        readonly path: string;
        readonly scope?: string | undefined;
        readonly enabled: boolean;
      }) =>
        setClaudeSkillEnabled({
          config: effectiveConfig,
          environment: processEnv,
          cwd: serverConfig.cwd,
          name: skill.name,
          scope: skill.scope,
          enabled: skill.enabled,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.mapError((cause) => ({ message: cause.detail, cause })),
        ),
    };

    const auth = yield* makeClaudeAuth({
      instanceId,
      credentialKey,
      binaryPath: effectiveConfig.binaryPath,
      environment: yield* makeClaudeEnvironment(effectiveConfig, processEnv),
      onChanged: Cache.invalidateAll(capabilitiesProbeCache).pipe(
        Effect.andThen(snapshot.refresh),
        Effect.ignore,
      ),
    });

    // Same rules as Codex: serialised on the config directory that holds the
    // login, one request id kept until Claude answers (a cooldown or rate
    // limit is an answer), then a re-probe.
    const consumeResetCredit = Effect.fn("ClaudeDriver.consumeResetCredit")(
      function* (creditId: string | undefined, attempt?: ResetAttempt) {
        const current = yield* snapshot.getSnapshot;
        const credits = current.usageLimits?.resetCredits;
        const grantId =
          attempt?.credit.creditId ??
          (creditId === undefined
            ? credits?.nextCreditId
            : credits?.options?.some((option) => option.creditId === creditId)
              ? creditId
              : undefined);
        if ((yield* readOauthTokenHash) || !grantId || !current.version || !(yield* usageAccess))
          return { outcome: "noCredit" as const, automatic: Boolean(attempt) };
        const version = current.version;
        // SCIENT-FORK:START — share the final-window claim across manual and automatic
        // callers. A Claude grant can contain multiple uses under one grant ID.
        const credit = credits?.expiring?.find((c) => c.creditId === grantId);
        const org = current.auth.workspaceId;
        const finalWindow =
          credit &&
          Date.parse(credit.expiresAt) - DateTime.toEpochMillis(yield* DateTime.now) <= 120_000;
        const key =
          attempt?.requestId ??
          (org && finalWindow
            ? yield* creditRedeemRequestId(`claude:${org}`, grantId).pipe(
                Effect.provideService(Digest.Digest, digest),
              )
            : undefined);
        // SCIENT-FORK:END
        const outcome = yield* resetCreditCoordinator.redeem(
          configDir,
          (requestId) =>
            ClaudeResetCredits.consumeClaudeResetCredit({
              configDir,
              accountConfigPath,
              version,
              grantId,
              requestId,
              ...(attempt ? { attempt } : {}), // SCIENT-FORK
            }),
          ClaudeResetCredits.isSettledClaudeResetCreditFailure,
          key, // SCIENT-FORK
        );
        return { outcome, automatic: Boolean(attempt) };
      },
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail:
              cause._tag === "ClaudeResetCreditError"
                ? cause.message
                : "Claude could not redeem the reset.",
            cause,
          }),
      ),
      Effect.tap(({ outcome, automatic }) =>
        automatic
          ? Effect.void
          : ResetCreditCoordinator.refreshAfterRedemption({
              outcome,
              getSnapshot: snapshot.getSnapshot,
              refresh: Cache.invalidateAll(capabilitiesProbeCache).pipe(
                Effect.andThen(snapshot.refresh),
              ),
            }).pipe(
              Effect.filterOrFail(
                (confirmed) => confirmed,
                () =>
                  new ProviderDriverError({
                    driver: DRIVER_KIND,
                    instanceId,
                    detail:
                      "The reset was applied, but Claude could not confirm the new limits. Refresh to check.",
                  }),
              ),
            ),
      ),
      Effect.map(({ outcome }) => outcome),
    );

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity: {
        ...fallbackContinuationIdentity,
        continuationKey: continuationGroupKey,
      },
      // Claude Code prefers a token to the directory's login, so its limits belong to the token.
      // macOS keys logins by the literal config directory, even across symlinks.
      usageLimitKeyForCwd: workspaceUsage,
      usageLimitKey: readOauthTokenHash.pipe(
        Effect.map((hash) =>
          hash
            ? { key: `token:${hash}`, isCredential: true }
            : platform === "darwin"
              ? { key: configDir }
              : undefined,
        ),
      ),
      displayName,
      accentColor,
      enabled,
      snapshot,
      invalidateCaches: Cache.invalidateAll(capabilitiesProbeCache),
      workspaceRescans: Stream.fromQueue(workspaceRescans),
      // Unreadable settings report no limit; the thread's own notice covers a refused mode.
      runtimeModeLimitsForCwd: (cwd: string) =>
        Effect.tryPromise({
          try: () => import("../../orchestration-v2/Adapters/ClaudeModeAvailability.ts"),
          catch: (cause) =>
            new ClaudeAgentSdkQueryRunnerError({ cause, method: "resolveSettings" }),
        }).pipe(
          Effect.flatMap(({ resolveClaudeModeAvailability }) =>
            resolveClaudeModeAvailability({
              settings: effectiveConfig,
              homePath: configDir,
              customHome,
              cwd,
              fileSystem,
              path,
            }),
          ),
          Effect.map((availability) =>
            availability.autoDisabledBy === undefined
              ? []
              : [{ mode: "auto" as const, reason: availability.autoDisabledBy }],
          ),
          Effect.orElseSucceed(() => []),
          Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
        ),
      snapshotForCwd: (cwd: string) =>
        !effectiveConfig.enabled
          ? snapshot.getSnapshot
          : snapshot.getSnapshot.pipe(
              Effect.flatMap((machineSnapshot) =>
                probeClaudeWorkspaceSnapshot(effectiveConfig, machineSnapshot, cwd, processEnv),
              ),
              Effect.zipWith(workspaceUsage(cwd), (project, scoped) =>
                scoped ? { ...project, usageLimits: scoped.usageLimits } : project,
              ),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
            ),
      skillActions,
      // SCIENT-FORK:START — Scient Extensions: live-session provider-native inventory.
      pluginActions,
      nativeInventoryChanges: Stream.fromPubSub(nativeInventory),
      // SCIENT-FORK:END
      orchestrationAdapter,
      textGeneration,
      voiceTranscriptCorrection,
      ...(connectionActions ? { connectionActions } : {}),
      managedRuntimeActions: managedRuntime.actions,
      investigatesCheckout: true,
      consumeResetCredit,
      consumeExpiringReset: (attempt) => consumeResetCredit(attempt.credit.creditId, attempt), // SCIENT-FORK
      auth,
    } satisfies ScientProviderInstance;
  }),
};

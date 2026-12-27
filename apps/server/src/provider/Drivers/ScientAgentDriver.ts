import { supportsScientClaudePlugins } from "@t3tools/contracts/scient/extensions";
import { ScientAgentSettings, type ServerSettings } from "@t3tools/contracts/settings";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderHost } from "@t3tools/provider-core/server/ProviderHost";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { makeScientAgentModelRefresh } from "../scient/ScientAgentModelRefresh.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { BackgroundPolicy } from "../../background/BackgroundPolicy.ts";
import { ServerConfig } from "../../config.ts";
import { customModelDiscoverySnapshot } from "../../customModelCapabilities.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { customModelSettingsSource, ScientServerSettings } from "../../scientServerSettings.ts";
import { ProviderConnectionActionError } from "../../scient/providerLifecycle/ProviderConnectionActions.ts";
import {
  makeScientAgentConnectionActions,
  readScientAgentAccounts,
} from "../../scient/providerLifecycle/ScientAgentConnectionActions.ts";
import { makeScientAgentManagedRuntimeResolution } from "../../scient/providerLifecycle/ScientAgentManagedRuntimeActions.ts";
import { makeOmpTextGeneration } from "../../textGeneration/OmpTextGeneration.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeOmpAdapterV2 } from "../../orchestration-v2/Adapters/OmpAdapterV2.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  checkOmpProviderStatus,
  makePendingOmpProvider,
  type OmpProviderStatus,
} from "../OmpProvider.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { makeOmpCustomModelsClientFactory } from "../omp/OmpCustomModels.ts";
import { OmpExecutableGate } from "../omp/OmpExecutableGate.ts";
import { sweepStaleOmpExtensionFiles } from "../omp/OmpExtensionBootstrap.ts";
import { OMP_ISOLATED_ARGS } from "../omp/OmpRpcProcess.ts";
import { defaultProviderContinuationIdentity } from "@t3tools/provider-core/server/driver";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import {
  haveProviderSnapshotSettingsChanged,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  scientAgentHelperEnvironment,
  scientAgentProcessEnvironment,
  scientAgentTarget,
} from "../scient/ScientAgentTarget.ts";
import { prepareScientAgentDevBroker } from "../scient/ScientAgentDevBroker.ts";
import {
  SCIENT_AGENT_CONFIG_FILES_ENV,
  hasImageGenerationAccount,
  writeScientAgentHostConfig,
} from "../scient/ScientAgentHostConfig.ts";
import type { ScientProviderDriver, ScientProviderInstance } from "../ScientProviderInstance.ts";
import { readProviderStatusCache, resolveProviderStatusCachePath } from "../providerStatusCache.ts";
import {
  makeScientAgentPluginInventory,
  runScientAgentPluginCommand,
} from "../../scient/extensions/ScientAgentPluginInventory.ts";
import { readScientAgentMcpServers } from "../../scient/extensions/ScientAgentMcpInventory.ts";
import {
  runScientAgentHostCommand,
  startScientAgentHostProcess,
} from "../../scient/extensions/ProviderPluginCommand.ts";
import {
  hasChatGptAccount,
  readScientAgentChatGptApps,
  scientAgentCapabilities,
  type ScientAgentCapabilities,
  SCIENT_AGENT_CHATGPT_APPS_ALL,
  SCIENT_AGENT_CHATGPT_APPS_ENV,
} from "../../scient/extensions/ScientAgentChatGptApps.ts";
import { makeSharedPluginStore } from "../../scient/extensions/SharedPluginStore.ts";
import { readScientClaudePlugins } from "../../scient/extensions/ClaudeInstalledPlugins.ts";
import { discoverScientAgentSkills } from "../scient/ScientAgentSkills.ts";
import { readScientAgentUsageLimits, scientAgentUsageReader } from "../scient/ScientAgentUsage.ts";
import { makeGrokNarrator, makePhononNarrator } from "../scient/ScientAgentNarration.ts";
import { makeScientAgentDictation } from "../scient/ScientAgentDictation.ts";
import { openScientAgentLiveVoiceCall } from "../scient/ScientAgentLiveVoiceHost.ts";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";

const DRIVER_KIND = scientAgentTarget.driverKind;
const decodeSettings = Schema.decodeSync(ScientAgentSettings);

export type ScientAgentDriverEnv =
  | ProviderHost
  | BackgroundPolicy
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | OmpExecutableGate
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ServerConfig
  | ServerSettingsService
  | ScientServerSettings;

/**
 * Scient Agent must use its own config/session/extension roots and cannot resume OMP conversations.
 * Share transport/tool bridge behavior, not OMP homes. Managed installs use qualified Scient
 * releases; configured executables remain usable independently.
 */
export const ScientAgentDriver: ScientProviderDriver<
  ScientAgentSettings,
  ScientAgentDriverEnv,
  Path.Path | ServerConfig
> = {
  driverKind: DRIVER_KIND,
  metadata: { displayName: scientAgentTarget.displayName, supportsMultipleInstances: false },
  configSchema: ScientAgentSettings,
  defaultConfig: () => decodeSettings({}),
  usage: scientAgentUsageReader,
  create: Effect.fn("ScientAgentDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const serverConfig = yield* ServerConfig;
    const eventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
    const serverSettings = yield* ServerSettingsService;
    const scientSettings = yield* ScientServerSettings;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const hostEnvironment = yield* HostProcess.Environment;
    const userId = yield* HostProcess.UserId;
    const failure = (detail: string) => (cause: { readonly message?: string }) =>
      new ProviderDriverError({ driver: DRIVER_KIND, instanceId, detail, cause });
    const effectiveConfig = { ...config, enabled } satisfies ScientAgentSettings;
    // Everything the agent owns (credentials, configuration, logs, caches,
    // its native addon) lives here, per instance.
    const root = path.join(
      serverConfig.stateDir,
      scientAgentTarget.stateNamespace,
      "instances",
      instanceId,
    );
    yield* fs
      .makeDirectory(root, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(failure("Could not create the Scient Agent state directory.")));
    const processEnv = scientAgentProcessEnvironment({
      instanceEnvironment: environment,
      root,
      platform,
    });
    const claudeHome = path.resolve(
      processEnv.CLAUDE_CONFIG_DIR?.trim() ||
        path.join(yield* HostProcess.HomeDirectory, ".claude"),
    );
    processEnv.CLAUDE_CONFIG_DIR = claudeHome;
    const userHome = yield* HostProcess.HomeDirectory;
    const brokerUrl = yield* Effect.tryPromise({
      try: () =>
        prepareScientAgentDevBroker({
          platform,
          desktop:
            serverConfig.mode === "desktop" && serverConfig.desktopBootstrapSecret !== undefined,
          environment: hostEnvironment,
          home: userHome,
          userId,
        }),
      catch: (cause) =>
        failure("Could not attach Scient Agent to the shared dev ChatGPT sign-in.")(
          cause instanceof Error ? cause : {},
        ),
    }).pipe(Effect.catch((error) => Effect.logWarning(error.detail).pipe(Effect.as(undefined))));
    if (brokerUrl !== undefined) processEnv.SCIENT_AGENT_DEV_CHATGPT_BROKER_URL = brokerUrl;
    // The Codex home whose installed plugins the codex-plugins source reads. A given CODEX_HOME is
    // expanded as Codex expands its home and passed on resolved, so both read the same folder.
    const configuredCodexHome = processEnv.CODEX_HOME?.trim();
    const codexHome = path.resolve(
      configuredCodexHome
        ? expandHomePath(configuredCodexHome, userHome)
        : path.join(userHome, ".codex"),
    );
    if (configuredCodexHome) processEnv.CODEX_HOME = codexHome;
    // Image generation waits for the provider check to find an account that can make images.
    const writeHostConfig = (imageAccount: boolean) =>
      writeScientAgentHostConfig(root, {
        computerControl: effectiveConfig.computerControl,
        imageGeneration: effectiveConfig.imageGeneration && imageAccount,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    processEnv[SCIENT_AGENT_CONFIG_FILES_ENV] = yield* writeHostConfig(false).pipe(
      Effect.mapError(failure("Could not write the Scient Agent settings Scient manages.")),
    );
    // Sessions Scient starts on its own (titles, commit messages, probes, sign-in) run without the
    // person's plugin hooks; conversations and voice calls keep them.
    const helperEnv = scientAgentHelperEnvironment(processEnv);
    // A crashed server never removed its extension files, and a bootstrap
    // it left unread still holds credentials.
    yield* sweepStaleOmpExtensionFiles({
      target: scientAgentTarget,
      stateDir: serverConfig.stateDir,
      startedAt: performance.timeOrigin,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const makeRpcClient = yield* makeOmpCustomModelsClientFactory(
      scientAgentTarget,
      customModelSettingsSource(serverSettings, scientSettings),
      instanceId,
      serverConfig.stateDir,
    ).pipe(Effect.mapError(failure("Could not prepare Scient Agent custom models.")));
    const managedRuntime = yield* makeScientAgentManagedRuntimeResolution({
      settings: effectiveConfig,
      baseDir: serverConfig.baseDir,
      environment: helperEnv,
      spawner,
      managedInstallationAllowed: serverConfig.mode === "desktop",
    });
    const launchConfig = {
      ...effectiveConfig,
      binaryPath: managedRuntime.effectiveBinaryPath,
    } satisfies ScientAgentSettings;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    // The agent signs in to several model accounts and reports its own list.
    // An agent build that does not describe its entries offers no sign-in.
    // The list itself says sign-in is available: `methods` stays empty, so a
    // client that predates the account method still decodes this provider.
    const stamp = (
      snapshot: ServerProviderDraft & Pick<OmpProviderStatus, "accounts" | "checkFailure">,
      capabilities: ScientAgentCapabilities = {
        runsApps: false,
        codexPlugins: false,
        codexRemotePlugins: false,
      },
    ): ServerProvider => {
      const { accounts, checkFailure, ...draft } = snapshot;
      return {
        ...stampIdentity(draft),
        usesClaudePlugins: supportsScientClaudePlugins(draft.version),
        usesCodexPlugins: capabilities.codexPlugins,
        usesCodexRemotePlugins: capabilities.codexRemotePlugins,
        ...(capabilities.agentPlugins === undefined
          ? {}
          : {
              agentPlugins: {
                versions: [...capabilities.agentPlugins.versions],
                components: [...capabilities.agentPlugins.components],
              },
            }),
        pluginHomes: {
          claude: claudeHome,
          ...(capabilities.codexPlugins ? { codex: codexHome } : {}),
        },
        // The apps of the agent's own ChatGPT sign-in, which only it holds and only a build
        // that runs them can use.
        accountAppsAvailable: capabilities.runsApps && hasChatGptAccount(accounts),
        connection: {
          methods: [],
          canDisconnect: false,
          operation: null,
          runtime: managedRuntime.summary,
          ...(checkFailure ? { checkFailure } : {}),
          ...(accounts ? { accounts } : {}),
        },
      };
    };
    // A model account the agent signs out leaves its account list; read the list again. Every open
    // conversation can fail on it at once, so requests during a check share the one after it.
    const accountChecks = yield* Queue.sliding<void>(1);
    const orchestrationAdapter = yield* makeOmpAdapterV2({
      target: scientAgentTarget,
      onAccountSignedOut: Effect.asVoid(Queue.offer(accountChecks, undefined)),
      instanceId,
      settings: launchConfig,
      homePath: root,
      // Conversations get the person's ChatGPT apps; title and other one-off runs do not.
      environment: {
        ...processEnv,
        [SCIENT_AGENT_CHATGPT_APPS_ENV]: SCIENT_AGENT_CHATGPT_APPS_ALL,
      },
      spawner,
      fileSystem: fs,
      path,
      random: yield* SecureRandom.SecureRandom,
      serverConfig,
      makeProcess: makeRpcClient,
      ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      continuations: yield* ProviderContinuationRequests.ProviderContinuationRequests,
    });
    const textGeneration = yield* makeOmpTextGeneration(
      scientAgentTarget,
      launchConfig,
      helperEnv,
      makeRpcClient,
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const mapSnapshotSettings = (settings: ServerSettings) => ({
      provider: effectiveConfig,
      enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
      customModels: customModelDiscoverySnapshot(settings.customModels.connections, instanceId),
    });
    const executableGate = yield* OmpExecutableGate;
    const runPluginCommand = (cwd: string | undefined, args: ReadonlyArray<string>) =>
      runScientAgentPluginCommand(
        launchConfig.binaryPath,
        helperEnv,
        cwd ?? serverConfig.stateDir,
        args,
      ).pipe(
        Effect.provideService(OmpExecutableGate, executableGate),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    // What this build last reported it can do, so one failed runtime-info read changes nothing.
    // After a restart that is what the saved status says: without it, a first read that fails
    // would report no Agent Plugins support and take plugin hooks from sessions that have them.
    // Only a known version says which build reported it: two unknown versions are not one build.
    const saved = yield* resolveProviderStatusCachePath({
      cacheDir: serverConfig.providerStatusCacheDir,
      instanceId,
    }).pipe(
      Effect.flatMap(readProviderStatusCache),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const lastCapabilities = yield* Ref.make<
      { readonly version: string; readonly capabilities: ScientAgentCapabilities } | undefined
    >(
      saved?.instanceId === instanceId && saved.driver === DRIVER_KIND && saved.version !== null
        ? {
            version: saved.version,
            capabilities: {
              ...(saved.agentPlugins === undefined ? {} : { agentPlugins: saved.agentPlugins }),
              // Saved only together with a ChatGPT account; without one it shows nothing anyway.
              runsApps: saved.accountAppsAvailable === true,
              codexPlugins: saved.usesCodexPlugins === true,
              codexRemotePlugins: saved.usesCodexRemotePlugins === true,
            },
          }
        : undefined,
    );
    const checkProvider = (cwd?: string) =>
      checkOmpProviderStatus(
        scientAgentTarget,
        launchConfig,
        helperEnv,
        makeRpcClient,
        cwd,
        readScientAgentAccounts,
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.tap((snapshot) =>
          snapshot.accounts === undefined
            ? Effect.void
            : writeHostConfig(hasImageGenerationAccount(snapshot.accounts)).pipe(Effect.ignore),
        ),
        Effect.flatMap((snapshot) =>
          effectiveConfig.enabled && snapshot.installed
            ? Effect.all(
                [
                  discoverScientAgentSkills((args) => runPluginCommand(cwd, args)),
                  // Limits belong to the accounts, not a workspace: read them on the main check.
                  cwd === undefined
                    ? readScientAgentUsageLimits(
                        (args) => runPluginCommand(cwd, args),
                        snapshot.accounts,
                        snapshot.models,
                      )
                    : Effect.undefined,
                  scientAgentCapabilities(
                    launchConfig.binaryPath,
                    processEnv,
                    serverConfig.stateDir,
                  ).pipe(
                    Effect.provideService(OmpExecutableGate, executableGate),
                    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                    Effect.provideService(FileSystem.FileSystem, fs),
                    Effect.provideService(Path.Path, path),
                  ),
                ],
                { concurrency: "unbounded" },
              ).pipe(
                Effect.flatMap(([skills, usageLimits, read]) =>
                  // A failed read keeps what this build last reported. A check that failed before it
                  // saw a version is no sign of another build: only a different version is.
                  // Forgetting here would restart running sessions without their plugin hooks.
                  Ref.modify(lastCapabilities, (saved) => {
                    const { version } = snapshot;
                    // Once another build was seen, nothing the previous one could do is known.
                    const last = version === null || saved?.version === version ? saved : undefined;
                    const known = read ?? last?.capabilities;
                    return [
                      known,
                      known === undefined || version === null
                        ? last
                        : { version, capabilities: known },
                    ];
                  }).pipe(
                    Effect.map((capabilities) =>
                      stamp(
                        { ...snapshot, skills, ...(usageLimits ? { usageLimits } : {}) },
                        capabilities,
                      ),
                    ),
                  ),
                ),
              )
            : Effect.succeed(stamp(snapshot)),
        ),
      );
    // One isolated agent process per sign-in or sign-out, in the caller's scope.
    const openSignIn = (desktopReturn?: string) =>
      makeRpcClient({
        target: scientAgentTarget,
        command:
          desktopReturn &&
          effectiveConfig.binaryPath === "scient-agent" &&
          hostEnvironment.SCIENT_LOCAL_DEV_APP_MANAGED === "1" &&
          hostEnvironment.SCIENT_NEXT_DEVELOPMENT_STATE === "true" &&
          serverConfig.devUrl &&
          serverConfig.mode === "desktop" &&
          hostEnvironment.SCIENT_DEV_SIGN_IN_AGENT &&
          path.isAbsolute(hostEnvironment.SCIENT_DEV_SIGN_IN_AGENT)
            ? hostEnvironment.SCIENT_DEV_SIGN_IN_AGENT
            : launchConfig.binaryPath,
        env: desktopReturn
          ? { ...helperEnv, SCIENT_AGENT_DESKTOP_RETURN: desktopReturn }
          : helperEnv,
        extraArgs: OMP_ISOLATED_ARGS,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.map((client) => ({
          events: client.events,
          command: client.command,
          extensionUiResponse: client.extensionUiResponse,
          redact: client.redaction.text,
        })),
        Effect.mapError(
          (cause) =>
            new ProviderConnectionActionError({
              message: "Scient could not start Scient Agent to manage the account.",
              cause,
            }),
        ),
      );
    // Account removal settles this exact instance's native conversations;
    // other instances own independent account roots and remain live.
    const connectionActions = makeScientAgentConnectionActions({
      open: openSignIn(),
      openWithReturn: openSignIn,
    });
    // Scient Agent has no updater of its own; Scient replaces the executable.
    const maintenance = makeManualOnlyProviderMaintenanceCapabilities({
      provider: DRIVER_KIND,
      packageName: null,
    });
    const snapshot = yield* makeManagedServerProvider<
      ProviderSnapshotSettings<ScientAgentSettings> & {
        readonly customModels: ReturnType<typeof customModelDiscoverySnapshot>;
      }
    >({
      resolveMaintenance: () => Effect.succeed(maintenance),
      getSettings: serverSettings.getSettings.pipe(Effect.map(mapSnapshotSettings)),
      streamSettings: serverSettings.streamChanges.pipe(Stream.map(mapSnapshotSettings)),
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        makePendingOmpProvider(scientAgentTarget, settings.provider).pipe(
          Effect.map((snapshot) => stamp(snapshot)),
        ),
      checkProvider: checkProvider(),
    }).pipe(
      Effect.mapError((cause) =>
        failure(`Failed to build the Scient Agent snapshot: ${cause.message ?? String(cause)}`)(
          cause,
        ),
      ),
    );
    const { snapshot: modelSnapshot, refreshModels } = yield* makeScientAgentModelRefresh(
      snapshot,
      instanceId,
    );
    const native = yield* makeScientAgentPluginInventory(
      runPluginCommand,
      (cwd) =>
        readScientClaudePlugins((args) => runPluginCommand(cwd, args), claudeHome, cwd).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        ),
      () =>
        Effect.all(
          [
            readScientAgentMcpServers(root),
            readScientAgentChatGptApps(launchConfig.binaryPath, processEnv, serverConfig.stateDir),
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Effect.map(([configured, chatGptApps]) => [...configured, ...chatGptApps]),
          Effect.provideService(OmpExecutableGate, executableGate),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        ),
      {
        list: (serverName) =>
          runScientAgentHostCommand(launchConfig.binaryPath, processEnv, serverConfig.stateDir, [
            "mcp",
            "list",
            ...(serverName === undefined ? [] : ["--server", serverName]),
          ]).pipe(
            Effect.provideService(OmpExecutableGate, executableGate),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          ),
        login: (serverName) =>
          startScientAgentHostProcess(launchConfig.binaryPath, processEnv, serverConfig.stateDir, [
            "mcp",
            "login",
            serverName,
          ]).pipe(
            Effect.provideService(OmpExecutableGate, executableGate),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          ),
      },
    ).pipe(Effect.provideService(Path.Path, path));
    const store = yield* makeSharedPluginStore({
      kind: "scient",
      claudeHome,
      agentRoot: root,
      installed: () => native.actions.listPlugins({}),
      run: (args) =>
        runScientAgentPluginCommand(
          launchConfig.binaryPath,
          processEnv,
          serverConfig.stateDir,
          args,
        ).pipe(
          Effect.provideService(OmpExecutableGate, executableGate),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        ),
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    yield* Queue.take(accountChecks).pipe(
      Effect.andThen(snapshot.refresh),
      Effect.forever,
      Effect.forkScoped,
    );
    const voiceDictation = yield* makeScientAgentDictation({
      binaryPath: launchConfig.binaryPath,
      environment: processEnv,
      workDir: root,
    }).pipe(
      Effect.provideService(OmpExecutableGate, executableGate),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const narratePodcast = yield* makePhononNarrator(
      launchConfig.binaryPath,
      processEnv,
      root,
    ).pipe(
      Effect.provideService(OmpExecutableGate, executableGate),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const narrateGrok = yield* makeGrokNarrator(launchConfig.binaryPath, processEnv, root).pipe(
      Effect.provideService(OmpExecutableGate, executableGate),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    // A voice call runs in an agent of its own, so it needs no running conversation.
    const liveVoiceHost = {
      openCall: openScientAgentLiveVoiceCall(
        makeRpcClient({
          target: scientAgentTarget,
          command: launchConfig.binaryPath,
          env: processEnv,
          extraArgs: OMP_ISOLATED_ARGS,
        }),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    };
    return {
      pluginActions: { ...native.actions, store },
      nativeInventoryChanges: native.reports,
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot: modelSnapshot,
      snapshotForCwd: checkProvider,
      refreshModels,
      orchestrationAdapter,
      textGeneration,
      connectionActions,
      managedRuntimeActions: managedRuntime.actions,
      voiceDictation,
      narratePodcast,
      narrateGrok,
      liveVoiceHost,
    } satisfies ScientProviderInstance;
  }),
};

import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import { AntigravitySettings } from "@t3tools/contracts/settings";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { settingsSecretLiteral } from "@t3tools/contracts/settingsSecretValue";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  createProviderVersionAdvisory,
  homebrewOwnershipFromCommandPath,
  isNixStoreCommandPath,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  normalizeCommandPath,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  NodeRuntimeUnavailableError,
  nodeRuntimeUnavailableMessage,
  resolveNodeExecutable,
  resolveSelfInvocation,
} from "@t3tools/shared/nodeRuntime";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
// SCIENT-FORK: one catalog read at a time per instance.
import * as Semaphore from "effect/Semaphore";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
// SCIENT-FORK: Marketplace plugin actions and the usage-limit probe read over HTTP.
import * as HttpClient from "effect/http/HttpClient";
import type { McpServer } from "effect-acp/compat";
import * as AcpErrors from "effect-acp/errors";

import {
  makeLazyProviderAdapter,
  makeLazyProviderTextGeneration,
} from "@t3tools/provider-core/server/lazyAdapter";
import { acpSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ServerSettings from "../../serverSettings.ts";
import {
  antigravityExpandsSkillsConfigHome,
  antigravityModelOptions,
  AntigravityProviderCapabilities,
  antigravitySessionMode,
  antigravitySharesProcess,
  isAntigravityTextGenerationAvailable,
  legacyAntigravityFamily,
} from "../acp/AntigravityConfig.ts";
// SCIENT-FORK:START — voice correction reuses Antigravity's guarded generator.
import type { AntigravityStructuredGenerationInput } from "../../textGeneration/AntigravityTextGeneration.ts";
import { makeAntigravityAcpVoiceTranscriptCorrection } from "../../scient/voice/AntigravityAcpVoiceTranscriptCorrection.ts";
// SCIENT-FORK:END
import type { ScientProviderDriver, ScientProviderInstance } from "../ScientProviderInstance.ts";
// SCIENT-FORK:START — only fixed categories leave the login process.
import {
  AntigravityBrowserRequested,
  canOpenAntigravityBrowser,
  supportsAntigravityBrowser,
  signInLimits,
  signInMessages,
  signInProblem,
  type SignInProblem,
} from "../../scient/providerLifecycle/antigravitySignIn.ts";
// SCIENT-FORK:END
import { makeAntigravityAuth, type AntigravityAuth } from "../AntigravityAuth.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import { isLauncherExecutable } from "../localBinaryProbe.ts";
import { brokenRuntimeError } from "../providerCompatibility.ts";
import * as AntigravityUsage from "./AntigravityUsage.ts";
import {
  ANTIGRAVITY_HELPER_RESOURCE_MESSAGE,
  AntigravityHelperResourceError,
  antigravityAuthConfigIssue,
  antigravityAuthLabel,
  antigravityAuthUsesBrowser,
  buildAntigravityAcpSpawnInput,
  isAntigravitySignInRequiredError,
  prepareAntigravityProfile,
  resolveAntigravityInstanceDirectories,
  splitSessionEnvironment,
  type AntigravityAuthConfig,
} from "../antigravityAuthSupport.ts";
import type { AntigravityAcpRuntimeInput } from "../acp/AntigravityAcpSupport.ts";
import { makeAntigravitySessionShell } from "../acp/AntigravitySessionShell.ts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { makeSharedAcpProcesses } from "@t3tools/provider-acp/server/SharedAcpProcess";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import {
  removeAntigravitySessionFiles,
  retireAntigravityRuntimeTempDirs,
} from "../acp/AntigravitySessionFiles.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import type {
  AntigravityAdapterOptions,
  AntigravityAdapterRuntimeInput,
} from "../../orchestration-v2/Adapters/AntigravityAdapter.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import {
  AntigravityProbeIncompatibility,
  makeAntigravityProvider,
} from "../AntigravityProvider.ts";
import { makeAntigravityUsageProbe } from "../antigravityUsageLimits.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import { defaultProviderContinuationIdentity } from "@t3tools/provider-core/server/driver";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import { DeferringFailedCheck } from "@t3tools/provider-core/server/managedProvider";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { readProviderStatusCache, resolveProviderStatusCachePath } from "../providerStatusCache.ts";
// SCIENT-FORK:START — legacy routing, managed runtime identity and account actions.
import {
  makeAntigravityInstanceConnectionActions,
  makeAntigravityRuntimeIdentity,
  usesLegacyAntigravityBackend,
} from "./ScientAntigravityDriver.ts";
export { usesLegacyAntigravityBackend } from "./ScientAntigravityDriver.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Antigravity Marketplace plugins through the instance's agy CLI.
import { makeAntigravityInstancePlugins } from "../../scient/extensions/AntigravityProviderStore.ts";
// SCIENT-FORK:END
import { discoverAntigravitySkills, resolveAntigravityUserHome } from "./AntigravitySkills.ts";
import {
  LegacyAntigravityDriver,
  type LegacyAntigravityDriverEnv,
} from "./LegacyAntigravityDriver.ts";

const DRIVER = ProviderDriverKind.make("antigravity");
const decodeSettings = Schema.decodeSync(AntigravitySettings);
const isNodeRuntimeUnavailableError = Schema.is(NodeRuntimeUnavailableError);
// SCIENT-FORK:START — native effort variants share manifest family metadata.
export const antigravityCatalogMatching: ModelCatalog.CatalogMatching = {
  family: (slug) => slug.replace(/-(low|medium|high)$/, ""),
};
// SCIENT-FORK:END
const isAntigravityHelperResourceError = Schema.is(AntigravityHelperResourceError);
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);
const isProviderSetupError = Schema.is(ProviderSetupError);
const isAcpErrorDetails = Schema.is(Schema.Struct({ details: Schema.String }));
/**
 * Threads that agree on this share a process. While agy connects a session's HTTP MCP servers it
 * starts no turn in any session, for up to 10 seconds, so a dead server only slows its own users.
 * T3's own address for a server differs per worktree, so its name counts there.
 */
const sharedProcessKey = (
  executable: AntigravityInstallation.AntigravityExecutable,
  { process, session }: ReturnType<typeof splitSessionEnvironment>,
  mcpServers: ReadonlyArray<McpServer>,
) =>
  JSON.stringify([
    executable.executablePath,
    executable.version,
    process,
    mcpServers
      .map((server) => {
        const url = "url" in server ? String(server.url) : "";
        return url.startsWith(`${session.T3_ACP_MCP_ENDPOINT}/`) ? String(server.name) : url;
      })
      .toSorted(),
  ]);

const RememberedRuntimeModes = Schema.fromJsonString(
  Schema.Struct({ authMethod: Schema.String, modes: Schema.Array(RuntimeMode) }),
);
const decodeRememberedRuntimeModes = Schema.decodeUnknownOption(RememberedRuntimeModes);
const encodeRememberedRuntimeModes = Schema.encodeSync(RememberedRuntimeModes);
const REFRESH_FAILED =
  "Could not refresh Antigravity models. The previous model list is unchanged.";
const PYTHON_SOCKS_REQUIRED = "python-socks is required to use a SOCKS proxy";

const manualAntigravityMaintenance = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER,
  packageName: null,
});

// The runner extends the host env, so the key must be present as undefined to be removed.
function antigravityPathUpdateEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: undefined };
  for (const key of [...Object.keys(env), ...Object.keys(process.env)]) {
    if (key.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE") next[key] = undefined;
  }
  return next;
}

function antigravityPathMaintenanceCapabilities(input: {
  readonly executablePath: string;
  readonly latestVersion: string | null;
  readonly lookupLatestVersion: Effect.Effect<string | null>;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
}): ProviderMaintenanceCapabilities {
  return {
    ...makeProviderMaintenanceCapabilities({
      provider: DRIVER,
      packageName: null,
      updateExecutable: input.executablePath,
      updateArgs: ["update"],
      updateLockKey: `${DRIVER}-path:${normalizeCommandPath(input.executablePath)}`,
      updateCommand: "agy update",
      platform: input.platform,
      env: antigravityPathUpdateEnv(input.env),
      latestVersion: input.latestVersion,
      lookupLatestVersion: input.lookupLatestVersion,
    }),
    latestVersionCacheKey: `${DRIVER}-cli-manifest`,
    requireVerifiedLatestVersion: true,
  };
}

function isAntigravityOfficialStandalonePath(input: {
  readonly realCommandPath: string;
  readonly platform: NodeJS.Platform;
  readonly userHome: string;
  readonly realUserHome: string;
  readonly localAppData: string | null;
  readonly realLocalAppData: string | null;
  readonly path: Pick<Path.Path, "join">;
}): boolean {
  if (input.platform === "win32") {
    const normalizedReal = normalizeCommandPath(input.realCommandPath);
    const roots = [
      input.localAppData,
      input.realLocalAppData,
      ...(input.localAppData === null
        ? [
            input.path.join(input.userHome, "AppData", "Local"),
            input.path.join(input.realUserHome, "AppData", "Local"),
          ]
        : []),
    ].filter((root): root is string => root !== null);
    return roots.some(
      (root) =>
        normalizedReal === normalizeCommandPath(input.path.join(root, "agy", "bin", "agy.exe")),
    );
  }
  return [
    input.path.join(input.userHome, ".local", "bin", "agy"),
    input.path.join(input.realUserHome, ".local", "bin", "agy"),
  ].some((candidate) => input.realCommandPath === candidate);
}

// Prove standalone ownership before offering `agy update`; leave package-managed, wrapped,
// read-only, or non-standard PATH installs manual-only.
const resolveAntigravityPathMaintenance = Effect.fn(
  "AntigravityDriver.resolveAntigravityPathMaintenance",
)(function* (input: {
  readonly executablePath: string;
  readonly latestVersion: string | null;
  readonly lookupLatestVersion: Effect.Effect<string | null>;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly userHome: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): Effect.fn.Return<ProviderMaintenanceCapabilities> {
  const manual = (installPath?: string) =>
    makeManualOnlyProviderMaintenanceCapabilities({
      provider: DRIVER,
      packageName: null,
      ...(installPath ? { installPath } : {}),
    });
  const realCommandPath = yield* input.fileSystem
    .realPath(input.executablePath)
    .pipe(Effect.orElseSucceed(() => null));
  if (realCommandPath === null) {
    return manual(input.executablePath);
  }
  const commandPaths = [input.executablePath, realCommandPath];
  if (
    commandPaths.some(isNixStoreCommandPath) ||
    homebrewOwnershipFromCommandPath(realCommandPath) !== null
  ) {
    return manual(realCommandPath);
  }
  const launcher = yield* isLauncherExecutable({
    realExecutablePath: realCommandPath,
    platform: input.platform,
    fs: input.fileSystem,
    path: input.path,
  });
  if (launcher) {
    return manual(realCommandPath);
  }
  const realUserHome = yield* input.fileSystem
    .realPath(input.userHome)
    .pipe(Effect.orElseSucceed(() => input.userHome));
  const localAppData =
    input.platform === "win32"
      ? Object.entries(input.env)
          .findLast(([key]) => key.toUpperCase() === "LOCALAPPDATA")?.[1]
          ?.trim() || null
      : null;
  const realLocalAppData =
    localAppData === null
      ? null
      : yield* input.fileSystem
          .realPath(localAppData)
          .pipe(Effect.orElseSucceed(() => localAppData));
  if (
    !isAntigravityOfficialStandalonePath({
      realCommandPath,
      platform: input.platform,
      userHome: input.userHome,
      realUserHome,
      localAppData,
      realLocalAppData,
      path: input.path,
    })
  ) {
    return manual(realCommandPath);
  }
  const writable = yield* input.fileSystem.access(realCommandPath, { writable: true }).pipe(
    Effect.andThen(
      input.fileSystem.access(input.path.dirname(realCommandPath), { writable: true }),
    ),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!writable) {
    return manual(realCommandPath);
  }
  return antigravityPathMaintenanceCapabilities({
    executablePath: realCommandPath,
    latestVersion: input.latestVersion,
    lookupLatestVersion: input.lookupLatestVersion,
    env: input.env,
    platform: input.platform,
  });
});

interface AntigravityActiveObservation {
  readonly executable: AntigravityInstallation.AntigravityExecutable;
  readonly pathCompatible: boolean;
  readonly pathMaintenance: ProviderMaintenanceCapabilities | undefined;
}

// SCIENT-FORK:START — a standalone PATH `agy` updates with `agy update`; other PATH installs stay
// manual-only. Scient's managed runtime actions own the managed runtime's updates.
function withVersionAdvisory(input: {
  readonly snapshot: ServerProvider;
  readonly manifestLatestVersion: string | null;
  readonly activeObservation: AntigravityActiveObservation | undefined;
}): ServerProvider {
  const { snapshot, manifestLatestVersion, activeObservation } = input;
  if (activeObservation?.executable.source !== "path") return snapshot;
  const currentVersion = activeObservation.executable.version ?? snapshot.version;
  if (!currentVersion || manifestLatestVersion === null) return snapshot;
  return {
    ...snapshot,
    versionAdvisory: createProviderVersionAdvisory({
      driver: DRIVER,
      currentVersion,
      latestVersion: manifestLatestVersion,
      checkedAt: snapshot.checkedAt,
      maintenanceCapabilities: activeObservation.pathMaintenance ?? manualAntigravityMaintenance,
    }),
  };
}
// SCIENT-FORK:END

// Keep upstream diagnostics in cause; only recognized, fixed text reaches clients.
function refreshFailureDetail(cause: unknown) {
  return isAcpRequestError(cause) &&
    cause.operation === "receive-response" &&
    isAcpErrorDetails(cause.data) &&
    cause.data.details.includes(PYTHON_SOCKS_REQUIRED)
    ? `${REFRESH_FAILED} Antigravity reported: ${PYTHON_SOCKS_REQUIRED}`
    : REFRESH_FAILED;
}

export type AntigravityDriverEnv =
  | AntigravityInstallation.AntigravityInstallation
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  // SCIENT-FORK: Marketplace plugin actions and the usage-limit probe read over HTTP.
  | HttpClient.HttpClient
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ServerSettings.ServerSettingsService
  | LegacyAntigravityDriverEnv;

export const AntigravityDriver: ScientProviderDriver<
  AntigravitySettings,
  AntigravityDriverEnv,
  AntigravityUsage.AntigravityUsage
> = {
  driverKind: DRIVER,
  metadata: { displayName: "Antigravity", supportsMultipleInstances: true },
  configSchema: AntigravitySettings,
  defaultConfig: () => decodeSettings({}),
  usage: AntigravityUsage.antigravityUsageReader,
  create: Effect.fn("AntigravityDriver.create")(function* (createInput) {
    const {
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      usageAccess = Effect.succeed(false),
      config,
    } = createInput;
    const settings = { ...config, enabled } satisfies AntigravitySettings;
    const platform = yield* HostProcess.Platform;
    const arch = yield* HostProcess.Architecture;
    // SCIENT-FORK:START — Intel instances with pre-ACP conversations keep their transport.
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const legacyIntelInstance =
      platform === "darwin" &&
      arch === "x64" &&
      !settings.binaryPath.trim() &&
      (yield* serverSettings.hasLegacyAntigravityHistory(instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: "Could not read Antigravity conversation history.",
              cause,
            }),
        ),
      ));
    // SCIENT-FORK:END
    if (
      usesLegacyAntigravityBackend({
        legacyIntelInstance,
        binaryPath: settings.binaryPath,
        platform,
        arch,
      })
    ) {
      return yield* LegacyAntigravityDriver.create(createInput);
    }

    const digest = yield* Digest.Digest;
    const random = yield* SecureRandom.SecureRandom; // SCIENT-FORK: connection actions
    const fileSystem = yield* FileSystem.FileSystem;
    // SCIENT-FORK: Marketplace plugin actions and the usage-limit probe read over HTTP.
    const httpClient = yield* HttpClient.HttpClient;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const host = yield* ProviderHost.ProviderHost;
    const selfInvocation = yield* resolveSelfInvocation();
    const installation = yield* AntigravityInstallation.AntigravityInstallation;
    const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const currentCatalog = modelCatalog.current(DRIVER);
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const auth: AntigravityAuthConfig = {
      authMethod: settings.authMethod,
      // The instance registry has already read a referenced key from its secret provider.
      apiKey: settingsSecretLiteral(settings.apiKey),
      gcpProject: settings.gcpProject,
      gcpLocation: settings.gcpLocation,
    };
    const authConfigIssue = antigravityAuthConfigIssue(auth);
    const processEnvironment = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(environment),
    );
    const hostPlatform = yield* HostProcess.Platform;
    const userHome = resolveAntigravityUserHome(
      hostPlatform,
      processEnvironment,
      yield* HostProcess.HomeDirectory,
    );
    const directories = yield* resolveAntigravityInstanceDirectories(
      host.paths.stateDir,
      instanceId,
    ).pipe(
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER,
            instanceId,
            detail: "Could not resolve the Antigravity profile directory.",
            cause,
          }),
      ),
    );
    const profileDirectory = directories.profile;
    // Only a session reports whether agy offers Auto, so keep the last answer across restarts.
    const runtimeModesPath = path.join(profileDirectory, "t3-runtime-modes.json");
    const rememberedRuntimeModes = yield* fileSystem.readFileString(runtimeModesPath).pipe(
      Effect.map((contents) =>
        decodeRememberedRuntimeModes(contents).pipe(
          Option.filter((saved) => saved.authMethod === auth.authMethod),
          Option.map((saved) => saved.modes),
          Option.getOrUndefined,
        ),
      ),
      Effect.orElseSucceed(() => undefined),
    );
    // The health check does not run a PATH agy, so start from the metadata last saved.
    const cachedStatus = yield* resolveProviderStatusCachePath({
      cacheDir: host.paths.providerStatusCacheDir,
      instanceId,
    }).pipe(
      Effect.flatMap(readProviderStatusCache),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const rememberedMetadata =
      cachedStatus?.instanceId === instanceId &&
      cachedStatus.driver === DRIVER &&
      cachedStatus.auth.type === auth.authMethod
        ? {
            version: cachedStatus.version,
            slashCommands: cachedStatus.slashCommands,
            models: cachedStatus.models,
          }
        : undefined;
    for (const directory of [
      directories.runtimeTemp,
      path.join(profileDirectory, "antigravity-acp", "tmp"),
    ]) {
      const removeRetired = yield* retireAntigravityRuntimeTempDirs(directory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      yield* Effect.forkScoped(removeRetired);
    }
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER,
      instanceId,
    });
    const stampBaseIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    // SCIENT-FORK:START — managed ACP runtime actions and the connection state they stamp.
    const { managedRuntimeActions, stampIdentity } = makeAntigravityRuntimeIdentity({
      instanceId,
      getSettings: serverSettings.getSettings,
      installation,
      settings,
      environment: processEnvironment,
      platform,
      arch,
      authMethod: auth.authMethod,
      stampBaseIdentity,
    });
    // SCIENT-FORK:END
    const driverScope = yield* Effect.scope;
    // A custom executable path takes precedence over the PATH CLI and the managed runtime.
    const managedRuntimeState = installation.state.pipe(
      Effect.map((state) => (settings.binaryPath.trim() === "" ? state : undefined)),
    );
    const updateChecksEnabled = host.settings.get.pipe(
      Effect.map((current) => current.enableProviderUpdateChecks),
      Effect.orElseSucceed(() => true),
    );
    let activeObservation: AntigravityActiveObservation | undefined;
    const resolveMaintenance = Effect.gen(function* () {
      // Resolving can spawn PATH probes; a disabled instance must not launch `agy`.
      if (!settings.enabled) return manualAntigravityMaintenance;
      const resolved = yield* installation
        .resolve(settings.binaryPath, processEnvironment)
        .pipe(Effect.option);
      if (Option.isSome(resolved) && resolved.value.source === "path") {
        return yield* resolveAntigravityPathMaintenance({
          executablePath: resolved.value.executablePath,
          // Defer to the live channel lookup so a withdrawn or unreachable manifest cannot
          // fall back to a stale cached version during one-click `agy update`.
          latestVersion: null,
          lookupLatestVersion: installation.fetchChannelVersion,
          env: processEnvironment,
          platform: hostPlatform,
          userHome,
          fileSystem,
          path,
        });
      }
      return manualAntigravityMaintenance;
    });
    // The manifest supplies catalog labels and known generation metadata;
    // preserve the account's native legacy status for unlisted models.
    const classifyModels = (draft: ServerProviderDraft) =>
      Effect.all([currentCatalog, installation.latestVersion, updateChecksEnabled]).pipe(
        Effect.flatMap(([catalog, manifestLatestVersion, checksEnabled]) => {
          const listed = draft.models.map((model) => model.slug);
          // SCIENT-FORK: effort variants take their family's catalog status first; T3's
          // matching then places the default.
          const classified = {
            ...draft,
            models: ModelCatalog.classifyCatalogModels(
              draft.models,
              catalog,
              antigravityCatalogMatching,
            ),
          };
          return stampIdentity(
            // The manifest default can be a runtime 1.3 ID; it marks the listed model it belongs to.
            ModelCatalog.applyModelCatalog(classified, catalog, {
              family: (slug) =>
                listed.includes(slug) ? slug : (legacyAntigravityFamily(listed, slug) ?? slug),
            }),
          ).pipe(
            Effect.map((snapshot) => {
              // A discarded failed check keeps the ready draft, so keep the observation that
              // produced it; an accepted missing-runtime result marks the draft not installed.
              const observation = draft.installed ? activeObservation : undefined;
              const canInstall =
                installation.supported &&
                settings.binaryPath.trim() === "" &&
                !(observation?.pathCompatible ?? false);
              return withVersionAdvisory({
                snapshot: {
                  ...snapshot,
                  setup: {
                    ...snapshot.setup,
                    canAuthenticate: snapshot.setup?.canAuthenticate ?? true,
                    canInstall,
                  },
                },
                manifestLatestVersion: checksEnabled ? manifestLatestVersion : null,
                activeObservation: observation,
              });
            }),
          );
        }),
      );

    const loadAcpSupport = Effect.tryPromise({
      try: () => import("../acp/AntigravityAcpSupport.ts"),
      catch: (cause) =>
        new ProviderSetupError({
          instanceId,
          operation: "start",
          detail: "Could not load Antigravity's ACP support.",
          cause,
        }),
    });

    const prepareSpawn = Effect.fn("AntigravityDriver.prepareSpawn")(function* (
      cwd: string,
      baseEnv: NodeJS.ProcessEnv,
      profileMcpLogFile?: string,
    ): Effect.fn.Return<
      {
        readonly executable: AntigravityInstallation.AntigravityExecutable;
        readonly spawn: AcpSessionRuntime.AcpSpawnInput;
        readonly profileMcpNames: ReadonlyArray<string>;
      },
      AcpErrors.AcpError | ProviderSetupError,
      Scope.Scope
    > {
      if (authConfigIssue !== null) {
        return yield* new ProviderSetupError({
          instanceId,
          operation: "configure",
          detail: authConfigIssue,
        });
      }
      // Thread variables affect the child environment, while health and startup select the same provider executable.
      const executable = yield* installation.acquire(settings.binaryPath, processEnvironment).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderSetupError({
              instanceId,
              operation: "resolve",
              detail: cause.detail,
              cause,
            }),
        ),
      );
      const profile = yield* prepareAntigravityProfile({
        profileDirectory,
        baseEnv: processEnvironment,
        auth,
        userHome,
        nativePlugins: executable.harnessPath === null, // SCIENT-FORK: the agy CLI loads plugins.
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.mapError((cause) =>
          isNodeRuntimeUnavailableError(cause.cause)
            ? new ProviderSetupError({
                instanceId,
                operation: "start",
                detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
                cause,
              })
            : isAntigravityHelperResourceError(cause.cause)
              ? new ProviderSetupError({
                  instanceId,
                  operation: "start",
                  detail: ANTIGRAVITY_HELPER_RESOURCE_MESSAGE,
                  cause,
                })
              : cause,
        ),
      );
      // Read after the profile is prepared: on Windows that copies the user's current mcp_config.json.
      const { readAntigravityProfileMcpNames } = yield* loadAcpSupport;
      const profileMcpNames = yield* readAntigravityProfileMcpNames(profileDirectory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      );
      const logFile =
        profileMcpLogFile === undefined
          ? undefined
          : yield* fileSystem
              .makeDirectory(path.dirname(profileMcpLogFile), { recursive: true })
              .pipe(
                Effect.as(profileMcpLogFile),
                Effect.orElseSucceed(() => undefined),
              );
      return {
        executable,
        profileMcpNames,
        spawn: buildAntigravityAcpSpawnInput({
          installation: executable,
          profile,
          cwd,
          baseEnv,
          auth,
          logFile,
        }),
      };
    });

    const runtimeIncompatibility = Effect.fn("AntigravityDriver.runtimeIncompatibility")(function* (
      executable: AntigravityInstallation.AntigravityExecutable,
      version: string | null | undefined,
    ) {
      if (!version) return;
      const advisory = yield* installation.compatibility(version);
      const action =
        executable.source === "managed"
          ? "Update it in Antigravity setup"
          : `Update the Antigravity executable at ${executable.executablePath}`;
      const refused = brokenRuntimeError({
        instanceId,
        name: "Antigravity",
        version,
        advisory,
        action,
      });
      if (refused) return refused;
    });

    const externalExecutableIdentity = Effect.fn("AntigravityDriver.externalExecutableIdentity")(
      function* (executablePath: string) {
        const target = yield* fileSystem.realPath(executablePath);
        const info = yield* fileSystem.stat(target);
        return {
          executablePath,
          target,
          device: info.dev,
          inode: info.ino.valueOrUndefined,
          size: info.size,
          modifiedAt: info.mtime.valueOrUndefined?.getTime(),
        };
      },
      Effect.orElseSucceed(() => undefined),
    );
    let nextExternalAttempt = 0;
    let completedExternalAttempt = 0;
    type ExternalExecutableIdentity = NonNullable<
      Effect.Success<ReturnType<typeof externalExecutableIdentity>>
    >;
    let rejectedExternalRuntime:
      | { readonly identity: ExternalExecutableIdentity; readonly version: string }
      | undefined;

    const sharedProcesses = yield* makeSharedAcpProcesses<{
      readonly shell: Effect.Success<ReturnType<typeof makeAntigravitySessionShell>>;
      readonly logFile: string | undefined;
    }>();

    const startSharedProcess = Effect.fn("AntigravityDriver.startSharedProcess")(function* (
      spawnAcpAgent: (typeof AcpSessionRuntime)["spawnAcpAgent"],
      spawn: AcpSessionRuntime.AcpSpawnInput & { readonly env: NodeJS.ProcessEnv },
      logFile: string | undefined,
    ) {
      const shell = yield* makeAntigravitySessionShell({
        directory: directories.shells,
        environment: spawn.env,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcess.Platform, hostPlatform),
        Effect.mapError(
          (cause) =>
            new AcpErrors.AcpTransportError({
              detail: "Could not prepare the shell for Antigravity's commands.",
              cause,
            }),
        ),
      );
      const agent = yield* spawnAcpAgent(
        { ...spawn, env: { ...spawn.env, ...shell.environment } },
        { shared: true },
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      return { launch: { shell, logFile }, agent };
    });

    const makeRuntime = Effect.fn("AntigravityDriver.makeRuntime")(function* (
      input: AntigravityAdapterRuntimeInput,
      options?: { readonly shareProcess: boolean },
    ): Effect.fn.Return<
      Effect.Success<ReturnType<AntigravityAdapterOptions["makeRuntime"]>>,
      AcpErrors.AcpError | ProviderSetupError,
      Scope.Scope
    > {
      // `buildAntigravityAcpSpawnInput` sets `extendEnv: false`, so thread variables only reach the
      // agent's shell through `baseEnv`.
      const {
        processEnvironment: threadEnvironment,
        profileMcpLogFile,
        onPairedHarness, // SCIENT-FORK
        ...runtimeInput
      } = input;
      const { executable, spawn, profileMcpNames } = yield* prepareSpawn(
        runtimeInput.cwd,
        threadEnvironment === undefined
          ? processEnvironment
          : { ...processEnvironment, ...threadEnvironment },
        profileMcpLogFile,
      );
      if (executable.harnessPath !== null) onPairedHarness?.(); // SCIENT-FORK
      const { makeAntigravityAcpRuntime, spawnAcpAgent } = yield* loadAcpSupport;
      let sharedLogFile: string | undefined;
      const mcpServers = (runtimeInput.httpMcpServers ?? []).filter(
        (server) => !profileMcpNames.includes(String(server.name)),
      );
      const shared =
        options?.shareProcess === true &&
        antigravitySharesProcess({
          platform: hostPlatform,
          authMethod: auth.authMethod,
          version: executable.version,
          environment: processEnvironment,
          mcpServers,
        })
          ? splitSessionEnvironment(spawn.env ?? {}, processEnvironment)
          : undefined;
      const runtime = yield* makeAntigravityAcpRuntime({
        ...runtimeInput,
        runtimeVersion: executable.version,
        authMethod: auth.authMethod,
        childProcessSpawner: spawner,
        spawn,
        profileMcpNames,
        ...(shared === undefined
          ? {}
          : {
              threadId: shared.session.T3CODE_THREAD_ID,
              connect: sharedProcesses
                .connect({
                  key: sharedProcessKey(executable, shared, mcpServers),
                  start: startSharedProcess(
                    spawnAcpAgent,
                    // The process outlives this thread, so it must not hold on to its worktree.
                    { ...spawn, cwd: profileDirectory, env: shared.process },
                    profileMcpLogFile,
                  ),
                  onSession: ({ shell }, sessionId) =>
                    shell.setSessionEnvironment(sessionId, shared.session).pipe(
                      Effect.catch((cause) =>
                        Effect.logWarning("Antigravity commands will lack their thread variables", {
                          cause,
                        }),
                      ),
                    ),
                })
                .pipe(
                  Effect.map(({ launch, agent }) => {
                    sharedLogFile = launch.logFile;
                    return agent;
                  }),
                ),
            }),
      });
      const startCompatible = Effect.fn("AntigravityDriver.startCompatible")(function* () {
        // A launcher can select a different runtime based on the thread's environment.
        const observeVersion = executable.version === null && threadEnvironment === undefined;
        const attempt = observeVersion ? ++nextExternalAttempt : 0;
        const identity = observeVersion
          ? yield* externalExecutableIdentity(executable.executablePath)
          : undefined;
        const version = (yield* runtime.initialize()).agentInfo?.version;
        const refused = yield* runtimeIncompatibility(executable, version);
        // An unversioned or late handshake cannot supersede a known version.
        if (version && identity && attempt > completedExternalAttempt) {
          completedExternalAttempt = attempt;
          rejectedExternalRuntime = refused ? { identity, version } : undefined;
        }
        if (refused) {
          return yield* new AcpErrors.AcpTransportError({ detail: refused.detail, cause: refused });
        }
        return yield* runtime.start();
      });
      return {
        ...runtime,
        profileMcpLogFile: sharedLogFile,
        setMode: (modeId: string) =>
          runtime.getModeState.pipe(
            Effect.flatMap((modeState) =>
              runtime.setMode(
                // SCIENT-FORK: Scient's managed 1.4.5 harness accepts `yolo` and `auto_edit`;
                // only the agy CLI needs them mapped. Native Auto still needs the session's offer.
                executable.harnessPath === null || modeId === "auto"
                  ? antigravitySessionMode(modeId, modeState)
                  : modeId,
              ),
            ),
          ),
        start: () =>
          startCompatible().pipe(
            Effect.tapError((cause): Effect.Effect<void> =>
              runtimeInput.onAuthorizationUrl === undefined &&
              isAntigravitySignInRequiredError(cause)
                ? provider.onAuthRequired
                : Effect.void,
            ),
          ),
      };
    });

    const makeDisposableRuntime = Effect.fn("AntigravityDriver.makeDisposableRuntime")(function* (
      input: Pick<AntigravityAcpRuntimeInput, "onAuthorizationUrl">,
    ) {
      const cwd = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "t3-antigravity-setup-" })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderSetupError({
                instanceId,
                operation: "start",
                detail: "Could not create an Antigravity setup workspace.",
                cause,
              }),
          ),
        );
      let sessionId: string | undefined;
      yield* Effect.addFinalizer(() =>
        removeAntigravitySessionFiles({
          profileDirectory,
          sessionId,
          cwd,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      );
      const runtime = yield* makeRuntime({
        cwd,
        mcpServers: [],
        // SCIENT-FORK: the default 90-second ACP ceiling would cut short the setup allowance.
        startupRequestTimeout: signInLimits.session,
        ...(input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {}),
      });
      return {
        ...runtime,
        start: () =>
          runtime.start().pipe(
            Effect.tap((started) =>
              Effect.sync(() => {
                sessionId = started.sessionId;
              }),
            ),
          ),
      };
    });

    // The agy CLI ignores T3's browser helper during ACP `authenticate`, so Google sign-in runs its
    // remote-friendly `--login`, which stores the sign-in where the ACP process reads it.
    const codeLogin = Effect.fn("AntigravityDriver.codeLogin")(function* (input: {
      readonly onSpawn: Effect.Effect<void>; // SCIENT-FORK
      readonly onAuthorizationUrl: (url: string) => Effect.Effect<void, AcpErrors.AcpError>;
    }) {
      if (auth.authMethod !== "oauth-personal") return undefined;
      // SCIENT-FORK:START — Scient's managed 1.4.5 harness signs in through ACP `authenticate`.
      const resolved = yield* installation
        .resolve(settings.binaryPath, processEnvironment)
        .pipe(Effect.option);
      if (Option.isSome(resolved) && resolved.value.harnessPath !== null) return undefined;
      // SCIENT-FORK:END
      const cwd = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "t3-antigravity-login-" })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderSetupError({
                instanceId,
                operation: "start",
                detail: "Could not create an Antigravity setup workspace.",
                cause,
              }),
          ),
        );
      const { executable, spawn, profileMcpNames } = yield* prepareSpawn(cwd, processEnvironment); // SCIENT-FORK
      if (executable.harnessPath !== null) return undefined; // SCIENT-FORK: see above.
      const failed = (detail: string, cause?: unknown) =>
        new ProviderSetupError({ instanceId, operation: "start", detail, cause });
      // SCIENT-FORK:START — explicit local desktop sign-in only. Keep profile and file storage flags,
      // and close the browser process before the ordinary separate session check.
      const version = executable.version;
      const refused = yield* runtimeIncompatibility(executable, version);
      if (refused)
        return yield* new AcpErrors.AcpTransportError({ detail: refused.detail, cause: refused });
      if (
        (yield* AntigravityBrowserRequested) &&
        canOpenAntigravityBrowser(
          hostPlatform,
          yield* HostProcess.Environment,
          processEnvironment,
          version,
        )
      ) {
        // The helper captures a link for manual sign-in. Here the CLI opens its own page.
        const {
          SSH_CONNECTION: _synthetic,
          BROWSER: _captureHelper,
          ...browserEnv
        } = spawn.env ?? {};
        const browserScope = yield* Scope.fork(yield* Effect.scope);
        const interactive = yield* Effect.gen(function* () {
          const { makeAntigravityAcpRuntime } = yield* loadAcpSupport;
          const runtime = yield* makeAntigravityAcpRuntime({
            cwd,
            mcpServers: [],
            profileMcpNames,
            runtimeVersion: executable.version,
            authMethod: auth.authMethod,
            childProcessSpawner: spawner,
            spawn: { ...spawn, env: browserEnv },
            startupRequestTimeout: signInLimits.session,
          });
          const info = yield* runtime.initialize();
          return supportsAntigravityBrowser(info, version) ? runtime : undefined;
        }).pipe(
          Effect.provideService(Scope.Scope, browserScope),
          // Reserve time for code entry within the preparation deadline if initialize hangs.
          Effect.timeout("2 minutes"),
          Effect.orElseSucceed(() => undefined),
        );
        if (interactive) {
          yield* input.onSpawn;
          return {
            completed: interactive.authenticate("oauth-personal").pipe(Effect.asVoid),
          };
        }
        // No page has been requested yet. Fall back without running two logins.
        yield* Scope.close(browserScope, Exit.void);
      }
      // SCIENT-FORK:END
      // Without a display it prints the link only, instead of opening a browser on this machine.
      const { DISPLAY: _display, WAYLAND_DISPLAY: _wayland, ...env } = spawn.env ?? {};
      const resolvedLogin = yield* resolveSpawnCommand(spawn.command, [...spawn.args, "--login"], {
        env,
      }).pipe(Effect.provideService(HostProcess.Platform, hostPlatform));
      const child = yield* spawner
        .spawn(
          ChildProcess.make(resolvedLogin.command, resolvedLogin.args, {
            cwd,
            env,
            extendEnv: false,
            shell: resolvedLogin.shell,
          }),
        )
        .pipe(Effect.mapError((cause) => failed("Could not start Antigravity sign-in.", cause)));
      // SCIENT-FORK:START — record delivery failure even if the child never exits.
      yield* input.onSpawn;
      let problem: SignInProblem | undefined;
      const deliveryFailed = yield* Deferred.make<never, ProviderSetupError>();
      const code = yield* Deferred.make<string>();
      // Attach the writer only once there is a response. A child can close stdin
      // before the user answers. Its exit and stderr explain why.
      yield* Deferred.await(code).pipe(
        Effect.flatMap((response) =>
          Stream.make(`${response}\n`).pipe(Stream.encodeText, Stream.run(child.stdin)),
        ),
        Effect.catch(() =>
          Effect.gen(function* () {
            // Give a concurrent process exit precedence over a broken pipe.
            yield* Effect.sleep("250 millis");
            if (yield* child.isRunning.pipe(Effect.orElseSucceed(() => true))) {
              yield* Deferred.fail(deliveryFailed, failed(signInMessages.delivery));
            }
          }),
        ),
        Effect.forkScoped,
      );
      let linkSeen = false;
      const output = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.map((line) => line.trim()),
        Stream.runForEach((line) => {
          if (line.startsWith("https://accounts.google.com/")) {
            linkSeen = true;
            return input.onAuthorizationUrl(line);
          }
          problem = signInProblem(line, problem);
          return Effect.void;
        }),
        Effect.forkScoped,
      );
      const errors = yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) =>
          Effect.sync(() => {
            problem = signInProblem(line, problem);
          }),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
      return {
        submit: (response: string) =>
          Effect.suspend(() => {
            problem = undefined;
            return Deferred.succeed(code, response).pipe(Effect.asVoid);
          }),
        completed: Effect.gen(function* () {
          // Stdout closes when the process exits, or this fails first on an unusable link.
          yield* Fiber.join(output).pipe(
            Effect.mapError((cause) =>
              failed("Antigravity returned an invalid Google sign-in link.", cause),
            ),
          );
          const exitCode = yield* child.exitCode.pipe(
            Effect.mapError((cause) => failed("Antigravity sign-in stopped unexpectedly.", cause)),
          );
          if (Number(exitCode) !== 0) {
            yield* Fiber.join(errors).pipe(Effect.timeoutOption("1 second"));
            const submitted = yield* Deferred.isDone(code);
            return yield* failed(
              signInMessages[problem ?? (submitted ? "exchange" : linkSeen ? "delivery" : "link")],
            );
          }
        }).pipe(Effect.raceFirst(Deferred.await(deliveryFailed))),
        // SCIENT-FORK:END
      };
    });

    const publishCatalog = Effect.fn("AntigravityDriver.publishCatalog")(function* (
      started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
      runtime: Pick<
        AcpSessionRuntime.AcpSessionRuntime["Service"],
        "getEvents" | "drainEvents" | "setModel"
      >,
      // SCIENT-FORK:START — the login path publishes the usable session before enrichment.
      alreadyPublished = false,
    ) {
      if (!alreadyPublished) {
        yield* provider.onSessionStarted(started);
        yield* authFlow.onSignedInElsewhere;
      }
      // SCIENT-FORK:END
      yield* Stream.runForEach(runtime.getEvents(), (event) => {
        if (event._tag === "EventStreamBarrier") {
          return Deferred.succeed(event.acknowledge, undefined).pipe(Effect.asVoid);
        }
        if (event._tag === "ConfigOptionsUpdated") {
          return provider.onConfigOptionsUpdated(event.configOptions, { fromCatalogProbe: true });
        }
        return event._tag === "AvailableCommandsUpdated"
          ? provider.onAvailableCommands(event.availableCommands)
          : Effect.void;
      }).pipe(Effect.forkScoped);
      // Thinking levels differ per model and are reported only for the selected one.
      const configOptions = started.sessionSetupResult.configOptions ?? [];
      const current = configOptions.find((option) => option.id === "model")?.currentValue;
      const otherModels = antigravityModelOptions(configOptions).filter(
        (model) => model.value !== current,
      );
      if (typeof current === "string" && otherModels.length > 0) {
        for (const model of otherModels) {
          yield* runtime.setModel(model.value).pipe(Effect.ignore);
        }
        yield* runtime.setModel(current).pipe(Effect.ignore);
      }
      yield* runtime.drainEvents;
    }, Effect.scoped);

    const authFlow: AntigravityAuth = yield* makeAntigravityAuth({
      instanceId,
      makeRuntime: makeDisposableRuntime,
      // A new sign-in may be another account; drop any in-flight quota read first.
      // SCIENT-FORK:START — publish the first session directly. Probe other models only
      // after login releases ownership, under the same gate as a user-initiated refresh.
      onAuthenticated: (started) =>
        Effect.suspend(() => provider.onSignedIn).pipe(
          Effect.andThen(provider.onSessionStarted(started)),
        ),
      afterReady: (started, runtime) =>
        antigravityModelOptions(started.sessionSetupResult.configOptions ?? []).length > 1
          ? refreshGate.withPermits(1)(publishCatalog(started, runtime, true))
          : undefined,
      // SCIENT-FORK:END
      onSignedOut: Effect.suspend(() => provider.onSignedOut),
      usesBrowser: antigravityAuthUsesBrowser(auth.authMethod),
      codeLogin,
      // SCIENT-FORK: which runtime the last check resolved, for a failed sign-in's analytics.
      runtimeFacts: () =>
        activeObservation === undefined
          ? undefined
          : {
              runtimeSource: activeObservation.executable.source,
              runtimeVersionKnown: activeObservation.executable.version !== null,
              runtimeVersion: activeObservation.executable.version ?? undefined, // SCIENT-FORK
            },
    });

    // Health checks must not open an ACP session; PATH agy only runs a cached --version / acp --help probe.
    const probe = Effect.gen(function* () {
      yield* modelCatalog.refreshInBackground;
      if (authConfigIssue !== null) {
        return yield* new ProviderSetupError({
          instanceId,
          operation: "configure",
          detail: authConfigIssue,
        });
      }
      // Rate-limited and gated on the update-checks setting inside the installation. Runs before
      // resolution, so a managed runtime this release refuses is still offered its update.
      const managedState = yield* managedRuntimeState;
      const checkedBeforeResolve = managedState?.installedVersion != null;
      if (checkedBeforeResolve) {
        yield* Effect.forkIn(installation.checkForUpdate, driverScope);
      }
      // A deferred periodic failure may be discarded with the ready draft kept, so it keeps the
      // observation that produced that draft. Accepted failures replace it.
      const deferringFailure = yield* DeferringFailedCheck;
      const executable = yield* installation.resolve(settings.binaryPath, processEnvironment).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (!deferringFailure) activeObservation = undefined;
          }),
        ),
        Effect.mapError(
          (cause) =>
            new ProviderSetupError({
              instanceId,
              operation: "resolve",
              detail: cause.detail,
              cause,
            }),
        ),
      );
      const pathMaintenance =
        executable.source === "path"
          ? yield* resolveAntigravityPathMaintenance({
              executablePath: executable.executablePath,
              latestVersion: null,
              lookupLatestVersion: installation.fetchChannelVersion,
              env: processEnvironment,
              platform: hostPlatform,
              userHome,
              fileSystem,
              path,
            })
          : undefined;
      if (managedState !== undefined && executable.source === "path" && !checkedBeforeResolve) {
        yield* Effect.forkIn(installation.checkForUpdate, driverScope);
      }
      const previousRejection = rejectedExternalRuntime;
      const identity =
        executable.version === null && previousRejection
          ? yield* externalExecutableIdentity(executable.executablePath)
          : undefined;
      const rememberedVersion =
        rejectedExternalRuntime && Equal.equals(rejectedExternalRuntime.identity, identity)
          ? rejectedExternalRuntime.version
          : undefined;
      const invalidatedVersion =
        previousRejection &&
        previousRejection === rejectedExternalRuntime &&
        identity &&
        rememberedVersion === undefined
          ? previousRejection.version
          : undefined;
      if (invalidatedVersion !== undefined || executable.version !== null) {
        rejectedExternalRuntime = undefined;
      }
      const version = executable.version ?? rememberedVersion;
      if (version) {
        const refused = yield* runtimeIncompatibility(executable, version);
        if (refused) {
          if (!deferringFailure) {
            activeObservation = { executable, pathCompatible: false, pathMaintenance };
          }
          return yield* new AntigravityProbeIncompatibility({ version, detail: refused.detail });
        }
      }
      activeObservation = {
        executable,
        pathCompatible: executable.source === "path" && executable.version !== null,
        pathMaintenance,
      };
      // Every session's profile needs Node.js for its browser helper; see prepareAntigravityProfile.
      yield* resolveNodeExecutable("Antigravity sign-in", processEnvironment).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new ProviderSetupError({
              instanceId,
              operation: "start",
              detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
              cause,
            }),
        ),
      );
      return {
        protocolVersion: 1,
        ...(invalidatedVersion === undefined ? {} : { invalidatedVersion }),
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
          sessionCapabilities: { list: {}, resume: {} },
        },
        authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
        agentInfo: {
          name: "antigravity-acp",
          title: "Google Antigravity",
          version: version ?? "unknown",
        },
      };
    });

    const usage = yield* makeAntigravityUsageProbe({
      environment: processEnvironment,
      profileDirectory,
      authMethod: auth.authMethod,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    const provider = yield* makeAntigravityProvider(settings, {
      environment: processEnvironment,
      stampIdentity: classifyModels,
      resolveMaintenance,
      canInstall: installation.supported && settings.binaryPath.trim() === "",
      snapshotInputChanges: Stream.merge(
        Stream.merge(
          installation.changes.pipe(
            Stream.changesWith(
              (previous, next) =>
                previous.version === next.version &&
                previous.installedVersion === next.installedVersion,
            ),
          ),
          installation.latestVersionChanges.pipe(Stream.changes),
        ),
        host.settings.changes.pipe(
          Stream.map((current) => current.enableProviderUpdateChecks),
          Stream.changes,
          Stream.tap((checksEnabled) =>
            checksEnabled
              ? managedRuntimeState.pipe(
                  Effect.flatMap((state) =>
                    state !== undefined &&
                    (state.installedVersion != null ||
                      activeObservation?.executable.source === "path")
                      ? Effect.forkIn(installation.checkForUpdate, driverScope)
                      : Effect.void,
                  ),
                )
              : Effect.void,
          ),
        ),
      ),
      probe,
      probeUsage: usage.probe,
      usageAccess,
      clearUsage: usage.clear,
      readAccountEmail: usage.accountEmail,
      auth: { type: auth.authMethod, label: antigravityAuthLabel(auth.authMethod) },
      discoverGlobalSkills: Effect.suspend(() =>
        discoverAntigravitySkills({
          userHome,
          profileDirectory,
          expandsHome: antigravityExpandsSkillsConfigHome(activeObservation?.executable.version),
        }),
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.mapError((cause) => cause.message),
        Effect.result,
      ),
      ...(rememberedRuntimeModes ? { rememberedRuntimeModes } : {}),
      rememberRuntimeModes: (modes) =>
        writeFileStringAtomically({
          filePath: runtimeModesPath,
          contents: encodeRememberedRuntimeModes({ authMethod: auth.authMethod, modes }),
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.catch(() => Effect.logWarning("Could not save Antigravity permission modes.")),
        ),
      ...(rememberedMetadata ? { rememberedMetadata } : {}),
      supportsTextGeneration: isAntigravityTextGenerationAvailable(profileDirectory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.orElseSucceed(() => false),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER,
            instanceId,
            detail: "Could not prepare the Antigravity provider status.",
            cause,
          }),
      ),
    );
    // The alias requests the model the picker shows as the default. The manifest default covers a
    // snapshot that has no default yet.
    const defaultModel = Effect.all([provider.snapshot.getSnapshot, currentCatalog]).pipe(
      Effect.map(
        ([snapshot, catalog]) =>
          snapshot.models.find((model) => model.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL))
            ?.slug ?? catalog?.defaultChatModel,
      ),
    );
    // Until a session reports models, the picker shows the ones last saved.
    const models = Effect.map(provider.snapshot.getSnapshot, (snapshot) =>
      snapshot.models.length > 0 ? snapshot.models : (rememberedMetadata?.models ?? []),
    );
    const supportsNativeGoals = provider.snapshot.getSnapshot.pipe(
      Effect.map(
        (snapshot) => snapshot.slashCommands?.some((command) => command.name === "goal") === true,
      ),
    );
    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: DRIVER,
      checksVersionAtHandshake: true,
      getCapabilities: () =>
        supportsNativeGoals.pipe(
          Effect.map((nativeGoals) => ({
            ...AntigravityProviderCapabilities,
            turns: {
              ...AntigravityProviderCapabilities.turns,
              supportsNativeGoals: nativeGoals,
            },
          })),
        ),
      planSelectionTransition: (transition) => Effect.succeed(acpSelectionTransition(transition)),
      loadModule: () =>
        Promise.all([
          import("../../orchestration-v2/Adapters/AntigravityAdapter.ts"),
          import("@t3tools/provider-acp/server/nativeLogging"),
        ]),
      create: Effect.fn("AntigravityDriver.createAdapter")(function* ([
        { makeAntigravityAdapter },
        { makeAcpNativeLoggerFactory },
      ]) {
        const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
        return yield* makeAntigravityAdapter({
          instanceId,
          selfInvocation,
          environment: processEnvironment,
          makeRuntime: (input) => makeRuntime(input, { shareProcess: true }),
          withProcess: authFlow.withProcess,
          defaultModel,
          models,
          supportsNativeGoals,
          profileDirectory,
          onSessionStarted: (started, cwd, session) =>
            provider
              .onSessionStarted(started, cwd, session)
              .pipe(Effect.andThen(authFlow.onSignedInElsewhere)),
          onSessionEvent: (event, cwd) => {
            if (event._tag === "ConfigOptionsUpdated") {
              return provider.onConfigOptionsUpdated(event.configOptions);
            }
            return event._tag === "AvailableCommandsUpdated"
              ? provider.onAvailableCommands(event.availableCommands, cwd)
              : Effect.void;
          },
          continuationRequests,
          nativeLogging: (threadId) =>
            makeNativeLogger({
              nativeEventLogger: loggers.native,
              provider: DRIVER,
              threadId,
            }),
        });
      }),
    });
    const textGeneration = yield* makeLazyProviderTextGeneration({
      driver: DRIVER,
      // SCIENT-FORK: the loaded ACP text generation writes podcast scripts.
      podcastText: true,
      load: Effect.promise(() => import("../../textGeneration/AntigravityTextGeneration.ts")).pipe(
        Effect.flatMap(({ makeAntigravityTextGeneration }) =>
          makeAntigravityTextGeneration({
            profileDirectory,
            defaultModel,
            models,
            withProcess: authFlow.withProcess,
            makeRuntime: (cwd) =>
              makeRuntime({
                cwd,
                mcpServers: [],
              }),
          }),
        ),
      ),
    });
    // SCIENT-FORK:START — voice correction reuses the guarded generator, loaded on first use.
    const voiceTranscriptCorrection = makeAntigravityAcpVoiceTranscriptCorrection(
      <A>(input: AntigravityStructuredGenerationInput<A>) =>
        Effect.promise(() => import("../../textGeneration/AntigravityTextGeneration.ts")).pipe(
          Effect.flatMap(({ makeAntigravityGeneration }) =>
            makeAntigravityGeneration({
              profileDirectory,
              defaultModel,
              withProcess: authFlow.withProcess,
              makeRuntime: (cwd) =>
                makeRuntime({
                  cwd,
                  mcpServers: [],
                }),
            }),
          ),
          Effect.flatMap((generation) => generation.generateStructured(input)),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
    );
    // SCIENT-FORK:END
    // SCIENT-FORK:START — assisted account actions over the official auth controller.
    const connectionActions = makeAntigravityInstanceConnectionActions({
      instanceId,
      authMethod: auth.authMethod,
      authFlow,
      randomUUID: random.uuidV4(),
    });
    // SCIENT-FORK:END

    // SCIENT-FORK:START — Antigravity Marketplace plugins through the instance's agy CLI.
    const plugins = yield* makeAntigravityInstancePlugins({
      installation,
      binaryPath: settings.binaryPath,
      environment: processEnvironment,
      stateDir: host.paths.stateDir,
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    // SCIENT-FORK:END

    // SCIENT-FORK:START — a read started before a runtime install must not publish its older
    // list after the post-install read, so catalog reads take turns.
    const refreshGate = yield* Semaphore.make(1);
    // SCIENT-FORK:END
    const refreshModels = Effect.fn("AntigravityDriver.refreshModels")(
      function* () {
        const processScope = yield* Scope.make();
        yield* Effect.addFinalizer((exit) => Scope.close(processScope, exit));
        yield* authFlow
          .withProcess(
            Scope.close(processScope, Exit.void),
            Effect.gen(function* () {
              const runtime = yield* makeDisposableRuntime({});
              const started = yield* runtime.start();
              yield* publishCatalog(started, runtime);
            }),
          )
          .pipe(Effect.provideService(Scope.Scope, processScope));
      },
      Effect.scoped,
      Effect.timeoutOrElse({
        // SCIENT-FORK:START — Antigravity unpacks itself (~320 MiB) on every start; slow disks need minutes.
        duration: "5 minutes",
        // SCIENT-FORK:END
        orElse: () =>
          Effect.fail(
            new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: "Antigravity model refresh timed out. Try again or check Google sign-in.",
            }),
          ),
      }),
      Effect.tapError((cause) =>
        isAntigravitySignInRequiredError(cause)
          ? provider.onAuthRequired
          : // The health check reports setup failures too, so re-run it to put this one on the card.
            cause._tag === "ProviderSetupError"
            ? provider.snapshot.refresh
            : Effect.void,
      ),
      Effect.mapError((cause) =>
        cause._tag === "ProviderDriverError"
          ? cause
          : new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: isAntigravitySignInRequiredError(cause)
                ? "Sign in to Antigravity in provider settings before refreshing models."
                : cause._tag === "ProviderSetupError" &&
                    (cause.operation === "configure" ||
                      cause.operation === "resolve" ||
                      cause.operation === "start")
                  ? cause.detail
                  : cause._tag === "AcpTransportError" &&
                      isProviderSetupError(cause.cause) &&
                      cause.cause.operation === "runtime"
                    ? cause.cause.detail
                    : refreshFailureDetail(cause),
              cause,
            }),
      ),
    );

    return {
      instanceId,
      driverKind: DRIVER,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot: provider.snapshot,
      snapshotForCwd: (cwd) =>
        !enabled
          ? provider.snapshot.getSnapshot
          : discoverAntigravitySkills({
              cwd,
              userHome,
              profileDirectory,
              // Only the version the last health check read from this executable counts: the
              // cached status may describe a binary that has since been replaced.
              expandsHome: antigravityExpandsSkillsConfigHome(
                activeObservation?.executable.version,
              ),
            }).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
              Effect.flatMap((skills) => provider.snapshotForCwd(cwd, skills)),
              Effect.mapError(
                (cause) =>
                  new ProviderDriverError({
                    driver: DRIVER,
                    instanceId,
                    detail: "Could not read Antigravity workspace skills.",
                    cause,
                  }),
              ),
            ),
      orchestrationAdapter,
      textGeneration,
      voiceTranscriptCorrection,
      auth: authFlow.controller,
      connectionActions,
      managedRuntimeActions,
      // SCIENT-FORK:START — Antigravity Marketplace plugins through the instance's agy CLI.
      pluginActions: plugins.actions,
      nativeInventoryChanges: plugins.reports,
      // SCIENT-FORK:END
      // SCIENT-FORK: catalog reads take turns (see refreshGate).
      refreshModels: () => refreshGate.withPermits(1)(refreshModels()),
    } satisfies ScientProviderInstance;
  }),
};

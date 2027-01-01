import {
  ManagedProviderRuntimeError,
  compareManagedRuntimeReleases,
  compareManagedRuntimeVersions,
  detectManagedRuntimeTarget,
  parseManagedMuseVersion,
  type ManagedRuntimeArtifactReceipt,
  hydrateManagedRuntimeArtifact,
  type ManagedProviderRuntime,
  type ManagedProviderRuntimeProgress,
  type ManagedProviderRuntimeQualificationInput,
  ManagedRuntimeFileError,
  type ManagedRuntimeArtifact,
  type ManagedRuntimeArtifactPolicy,
  type ManagedRuntimeCatalogProvider,
  managedRuntimeTargetKey,
  type ManagedRuntimeTarget,
} from "@scientfactory/provider-runtime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  ProviderManagedRuntimeAction,
  ProviderRuntimeDiagnostics,
  ProviderRuntimePlan,
  ProviderRuntimeSummary,
} from "@t3tools/contracts/providerLifecycle";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath, resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type {
  ProviderManagedRuntimeActions,
  ProviderManagedRuntimeProgress,
} from "../../provider/ScientProviderInstanceSeams.ts";
import {
  parseGenericCliVersion,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  isProviderConnectionActionError,
  providerConnectionActionError as runtimeError,
} from "./ProviderConnectionActions.ts";
import {
  ManagedRuntimeCatalog,
  resolveManagedRuntimeCatalogCandidate,
  resolveManagedRuntimeRepairArtifact,
} from "./ManagedRuntimeCatalog.ts";

// An install that ignores its cancellation must not hold the provider for good.
const CANCELLED_INSTALL_SETTLE_LIMIT = "30 seconds";

export function detectTargetSafely(input: {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
}) {
  try {
    return detectManagedRuntimeTarget(input);
  } catch {
    return undefined;
  }
}

export function managedRuntimeInstallationFailureMessage(
  providerName: string,
  cause: unknown,
): string {
  const summary = `Scient could not install the private ${providerName} runtime.`;
  if (cause instanceof ManagedRuntimeFileError || cause instanceof ManagedProviderRuntimeError)
    return `${summary} ${cause.message}`;
  // Other messages can carry paths or secrets; a system error code carries neither.
  const code =
    cause instanceof Error && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : undefined;
  return code && /^E[A-Z]+$/u.test(code) ? `${summary} System error ${code}.` : summary;
}

/** Progress text while a download waits to try again after a temporary failure. */
function managedRuntimeRetryMessage(
  providerName: string,
  retry: NonNullable<ManagedProviderRuntimeProgress["retry"]>,
): string {
  return `Couldn't download ${providerName} (${retry.reason}). Trying again, ${retry.retry} of ${retry.retries}.`;
}

function managedRuntimeStageMessage(
  providerName: string,
  stage: ManagedProviderRuntimeProgress["stage"],
  releaseSource: string,
): string {
  switch (stage) {
    case "preparing":
      return `Preparing the private ${providerName} runtime.`;
    case "downloading":
      return `Downloading ${providerName} from the qualified ${releaseSource} release.`;
    case "verifying":
      return `Verifying the ${providerName} download.`;
    case "installing":
      return `Installing the private ${providerName} runtime.`;
    case "testing":
      return `Testing the installed ${providerName} runtime.`;
    case "activating":
      return `Activating the verified ${providerName} runtime.`;
  }
}

/** The progress report shown for one step of a managed install. */
export function managedRuntimeProgressReport(
  providerName: string,
  progress: ManagedProviderRuntimeProgress,
  releaseSource = "official",
): ProviderManagedRuntimeProgress {
  const retry = progress.retry;
  return {
    status: progress.stage,
    message: retry
      ? managedRuntimeRetryMessage(providerName, retry)
      : managedRuntimeStageMessage(providerName, progress.stage, releaseSource),
    ...(retry ? { retrying: true } : {}),
    ...(progress.downloadedBytes === undefined
      ? {}
      : { downloadedBytes: progress.downloadedBytes }),
    ...(progress.totalBytes === undefined ? {} : { totalBytes: progress.totalBytes }),
    ...(progress.download ? { download: progress.download } : {}),
  };
}

/**
 * Passes a progress report on when it says something new: another stage, a retry, download facts,
 * or a move of at least 1 MiB either way (a server that ignores a range starts over from zero).
 */
export function makeManagedRuntimeProgressFilter(): (
  progress: ManagedProviderRuntimeProgress,
) => boolean {
  let lastStage: ManagedProviderRuntimeProgress["stage"] | undefined;
  let lastBytes = 0;
  return (progress) => {
    const bytes = progress.downloadedBytes ?? 0;
    const report =
      progress.stage !== lastStage ||
      Math.abs(bytes - lastBytes) >= 1024 * 1024 ||
      (progress.totalBytes !== undefined && bytes === progress.totalBytes) ||
      progress.retry !== undefined ||
      progress.download !== undefined;
    if (report) {
      lastStage = progress.stage;
      lastBytes = bytes;
    }
    return report;
  };
}

/** What `binary --version` prints when it exits 0 within five seconds. */
export const readConfiguredRuntimeVersion = Effect.fn(
  "ManagedProviderRuntimeActions.readConfiguredRuntimeVersion",
)(function* (input: {
  readonly binary: string;
  readonly environment: NodeJS.ProcessEnv;
  /** Whether the child also inherits the server's own environment. */
  readonly extendEnv: boolean;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
}) {
  const resolved = yield* resolveSpawnCommand(input.binary, ["--version"], {
    env: input.environment,
    extendEnv: input.extendEnv,
  });
  const result = yield* spawnAndCollect(
    input.binary,
    ChildProcess.make(resolved.command, resolved.args, {
      env: input.environment,
      extendEnv: input.extendEnv,
      shell: resolved.shell,
    }),
  ).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner),
    Effect.timeoutOption("5 seconds"),
    Effect.result,
  );
  return result._tag === "Success" &&
    Option.isSome(result.success) &&
    result.success.value.code === 0
    ? Option.some(`${result.success.value.stdout}\n${result.success.value.stderr}`)
    : Option.none<string>();
});

/**
 * Decides whether the configured (custom or system) runtime is healthy: its
 * `--version` output when it is, none when it is not.
 */
export type ConfiguredRuntimeProbe = (
  binary: string,
  environment: NodeJS.ProcessEnv,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) => Effect.Effect<Option.Option<string>>;

const readHealthyConfiguredRuntime: ConfiguredRuntimeProbe = (binary, environment, spawner) =>
  readConfiguredRuntimeVersion({ binary, environment, extendEnv: true, spawner });

const CURSOR_CLI_VERSION = /\b\d{4}\.\d{2}\.\d{2}-[0-9a-f]{7,40}\b/u;

/** The release a runtime's `--version` output names, in its provider's own version scheme. */
export function parseConfiguredRuntimeVersion(
  provider: ManagedRuntimeCatalogProvider,
  output: string,
): string | null {
  return provider === "muse"
    ? (parseManagedMuseVersion(output) ?? null)
    : provider === "cursor"
      ? (CURSOR_CLI_VERSION.exec(output)?.[0] ?? null)
      : parseGenericCliVersion(output);
}

/**
 * Whether using the managed release instead of the system runtime would move
 * to an older release. A system version Scient cannot read or compare is not
 * known to be newer.
 */
export function isManagedRuntimeDowngrade(input: {
  readonly artifact: ManagedRuntimeArtifact | undefined;
  readonly systemVersion: string | null;
}): boolean {
  return (
    input.artifact !== undefined &&
    input.systemVersion !== null &&
    compareManagedRuntimeVersions({
      provider: input.artifact.provider,
      current: input.systemVersion,
      candidate: input.artifact.version,
    }) === "older"
  );
}

/**
 * Why Codex's private copy that failed its check is not repaired or updated
 * while a newer PATH Codex stands in for it: both releases.
 */
export function managedRuntimeDowngradeMessage(input: {
  readonly providerName: string;
  readonly managedVersion: string;
  readonly systemVersion: string;
}): string {
  return `Scient-managed ${input.providerName} ${input.managedVersion} is older than the ${input.providerName} ${input.systemVersion} installed on this computer, so Scient keeps using the system installation.`;
}

/**
 * Diagnostics for choosing the qualified managed release instead of a system
 * runtime. Unknown versions stay explicit; comparison metadata is bound to the
 * catalog revision so a changed plan must be refreshed before execution.
 */
export function managedRuntimeSwitchPlan(input: {
  readonly providerName: string;
  readonly artifact: ManagedRuntimeArtifact | undefined;
  readonly systemVersion: string | null;
}): Pick<ProviderRuntimePlan, "catalogRevision" | "message" | "systemVersion" | "olderThanSystem"> {
  const { providerName, systemVersion } = input;
  const managedVersion = input.artifact?.version ?? "";
  const olderThanSystem = isManagedRuntimeDowngrade(input);
  const scope = `${providerName} accounts in this environment that use the default runtime will use`;
  const decision = olderThanSystem
    ? ":older-than-system"
    : systemVersion === null
      ? ":system-version-unknown"
      : "";
  return {
    systemVersion,
    olderThanSystem,
    catalogRevision: `${input.artifact?.catalogRevision ?? "unavailable"}${decision}`,
    message: olderThanSystem
      ? `Scient-managed ${providerName} ${managedVersion} is older than your installed ${providerName} ${systemVersion}. Scient will use its own verified copy; your installation stays as it is. ${scope} that copy; custom paths remain unchanged.`
      : systemVersion === null
        ? `Scient does not know which ${providerName} version, if any, is installed on this computer (system version unknown), so Scient-managed ${providerName} ${managedVersion} may be older than it. Scient will use its own verified copy; an existing installation stays as it is. ${scope} that copy; custom paths remain unchanged.`
        : `Scient will install private ${providerName} ${managedVersion} and use it instead of the system installation (${systemVersion}), which stays untouched. ${scope} the verified private copy; custom paths remain unchanged.`,
  };
}

export function resolveManagedRuntimeSource(input: {
  readonly hasCustomRuntime: boolean;
  readonly configuredRuntimeHealthy: boolean;
  readonly managedInstalled: boolean;
  readonly managedSelected: boolean;
}): ProviderRuntimeSummary["source"] {
  if (input.hasCustomRuntime) return input.configuredRuntimeHealthy ? "custom" : "unknown";
  if (input.managedSelected) return "scient_managed";
  if (input.configuredRuntimeHealthy) return "system";
  return input.managedInstalled ? "scient_managed" : "missing";
}

export function resolveManagedRuntimePolicy(input: {
  readonly source: ProviderRuntimeSummary["source"];
  readonly artifact: ManagedRuntimeArtifact | undefined;
  readonly installed: boolean;
  readonly installedVersion: string | null;
  readonly installedArtifact?: ManagedRuntimeArtifactReceipt | null | undefined;
  readonly managedInstallationAllowed: boolean;
}): {
  readonly supportTier: ProviderRuntimeSummary["supportTier"];
  readonly actions: ReadonlyArray<ProviderManagedRuntimeAction>;
  readonly useManagedPath: boolean;
} {
  const fullyAssisted =
    input.managedInstallationAllowed && input.artifact?.supportTier === "fully_assisted";
  const actions: ReadonlyArray<ProviderManagedRuntimeAction> = !fullyAssisted
    ? []
    : input.source === "missing"
      ? ["install"]
      : input.source === "system"
        ? // Using the managed copy instead is the user's choice, whatever the
          // two releases are; the plan shows both before anything starts.
          ["install"]
        : input.source === "scient_managed"
          ? input.installed &&
            input.artifact &&
            input.installedVersion !== null &&
            compareManagedRuntimeReleases({
              provider: input.artifact.provider,
              current:
                input.installedArtifact?.version === input.installedVersion
                  ? input.installedArtifact
                  : { version: input.installedVersion },
              candidate: input.artifact,
            }) === "newer"
            ? ["update", "repair", "remove"]
            : ["repair", "remove"]
          : [];
  return {
    supportTier:
      input.artifact?.supportTier === "fully_assisted" && !input.managedInstallationAllowed
        ? "external_runtime_supported"
        : (input.artifact?.supportTier ?? "unsupported"),
    actions,
    useManagedPath:
      input.source === "scient_managed" || (input.source === "missing" && fullyAssisted),
  };
}

export function nativeProviderRuntimeBackendLabel(platform: NodeJS.Platform): string {
  if (platform === "win32") return "Windows native";
  if (platform === "darwin") return "macOS native";
  return "Linux native";
}

export function makeManagedProviderRuntimeDiagnostics(input: {
  readonly executable: string;
  readonly source: ProviderRuntimeSummary["source"];
  readonly managedVersion: string | null;
  readonly homePath: string | null;
  readonly backend: string;
}): ProviderRuntimeDiagnostics {
  return {
    executable: input.executable,
    version: input.source === "scient_managed" ? input.managedVersion : null,
    homePath: input.homePath,
    backend: input.backend,
  };
}

export interface ManagedProviderRuntimeResolution {
  readonly effectiveBinaryPath: string;
  readonly usesManagedPath: boolean;
  readonly summary: ProviderRuntimeSummary;
  readonly actions: ProviderManagedRuntimeActions;
}

export const makeManagedProviderRuntimeResolution = Effect.fn(
  "ManagedProviderRuntimeActions.makeResolution",
)(function* (input: {
  readonly configuredBinaryPath: string;
  readonly defaultBinary: string;
  readonly providerName: string;
  readonly providerSlug: string;
  readonly runtime: ManagedProviderRuntime;
  readonly bundledArtifact: ManagedRuntimeArtifact | undefined;
  /** Compiled packaging rules may precede the first published release. */
  readonly artifactPolicy?: ManagedRuntimeArtifactPolicy | undefined;
  readonly contractRevision: number;
  readonly targetLabel: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly configuredRuntimeProbeAllowed?: boolean | undefined;
  readonly qualify?:
    | ((input: ManagedProviderRuntimeQualificationInput) => Promise<void>)
    | undefined;
  /** A provider whose processes need more than a plain `--version` run supplies its own. */
  readonly probeConfiguredRuntime?: ConfiguredRuntimeProbe | undefined;
  readonly managedInstallationAllowed: boolean;
  readonly sourceLabel: string;
  readonly managedInstallationLimitation: string;
  readonly diagnosticsHomePath: string | null;
  readonly diagnosticsBackend: string;
}): Effect.fn.Return<ManagedProviderRuntimeResolution, never> {
  const {
    bundledArtifact,
    defaultBinary,
    environment,
    managedInstallationAllowed,
    providerName,
    providerSlug,
    runtime,
    spawner,
    targetLabel,
  } = input;
  const artifactPolicy = input.artifactPolicy ?? bundledArtifact;
  const catalogService = yield* ManagedRuntimeCatalog;
  const resolveCandidate = (refresh: boolean) =>
    (refresh ? catalogService.refresh : catalogService.current).pipe(
      Effect.map((catalog) =>
        resolveManagedRuntimeCatalogCandidate({
          catalog,
          bundledArtifact,
          artifactPolicy,
          contractRevision: input.contractRevision,
        }),
      ),
    );
  const artifact = yield* resolveCandidate(false);
  yield* Effect.tryPromise({
    try: () => runtime.reconcile(artifact),
    catch: (cause) =>
      runtimeError(`Scient could not reconcile managed ${providerName} staging.`, cause),
  }).pipe(Effect.ignore);

  // An installed receipt remains usable offline, even when this app shipped
  // before the family's first release. Reapply current packaging policy to it.
  const inspectManaged = (candidate: ManagedRuntimeArtifact | undefined) =>
    Effect.tryPromise({
      try: async () => {
        if (!artifactPolicy) return undefined;
        let inspectionArtifact = candidate ?? bundledArtifact;
        if (!inspectionArtifact) {
          const state = await runtime.readState();
          inspectionArtifact =
            state?.schemaVersion === 3
              ? hydrateManagedRuntimeArtifact(artifactPolicy, state.activeArtifact)
              : undefined;
        }
        if (!inspectionArtifact) return undefined;
        return { artifact: inspectionArtifact, status: await runtime.status(inspectionArtifact) };
      },
      catch: (cause) =>
        runtimeError(`Scient could not inspect managed ${providerName} state.`, cause),
    });

  const hasCustomRuntime = input.configuredBinaryPath !== defaultBinary;
  const probeConfiguredRuntime = (input.probeConfiguredRuntime ?? readHealthyConfiguredRuntime)(
    input.configuredBinaryPath,
    environment,
    spawner,
  ).pipe(Effect.catchCause(() => Effect.succeed(Option.none<string>())));
  const configuredRuntimeVersionOutput =
    input.configuredRuntimeProbeAllowed === false
      ? Option.none<string>()
      : yield* probeConfiguredRuntime;
  const configuredRuntimeHealthy = Option.isSome(configuredRuntimeVersionOutput);
  const systemVersionOf = (versionOutput: Option.Option<string>) =>
    artifactPolicy && Option.isSome(versionOutput)
      ? parseConfiguredRuntimeVersion(artifactPolicy.provider, versionOutput.value)
      : null;
  /**
   * The latest look at the configured runtime. The first one, above, decided
   * which runtime this instance launches; the tool can be upgraded, installed
   * or removed outside Scient afterwards. Managed actions and completed
   * vendor installs both refresh it. Ordinary catalog reads stay cheap.
   */
  const latestConfiguredRuntime = yield* Ref.make(configuredRuntimeVersionOutput);
  const refreshConfiguredRuntime =
    input.configuredRuntimeProbeAllowed === false || hasCustomRuntime
      ? Effect.void
      : probeConfiguredRuntime.pipe(
          Effect.flatMap((result) => Ref.set(latestConfiguredRuntime, result)),
        );
  const configuredExecutable = configuredRuntimeHealthy
    ? yield* resolveCommandPath(input.configuredBinaryPath, {
        env: environment,
        extendEnv: true,
      }).pipe(
        Effect.provide(NodeServices.layer),
        Effect.map((resolved) => resolved ?? input.configuredBinaryPath),
      )
    : input.configuredBinaryPath;
  const inspection = yield* inspectManaged(artifact).pipe(Effect.orElseSucceed(() => undefined));
  const managedStatus = Option.fromUndefinedOr(inspection?.status);
  const managedInstalled = Option.isSome(managedStatus) && managedStatus.value.installed;
  const managedSelected = Option.isSome(managedStatus) && managedStatus.value.selected;
  const source = resolveManagedRuntimeSource({
    hasCustomRuntime,
    configuredRuntimeHealthy,
    managedInstalled,
    managedSelected,
  });
  const initialPolicy = resolveManagedRuntimePolicy({
    source,
    artifact: artifact ?? inspection?.artifact,
    installed: managedInstalled,
    installedVersion: Option.isSome(managedStatus) ? managedStatus.value.activeVersion : null,
    installedArtifact: Option.isSome(managedStatus) ? managedStatus.value.activeArtifact : null,
    managedInstallationAllowed,
  });
  // A selected release whose executable is gone keeps its own path: launching another
  // release on disk would run it under the selected release's name.
  const effectiveBinaryPath = initialPolicy.useManagedPath
    ? (managedInstalled || managedSelected) && Option.isSome(managedStatus)
      ? managedStatus.value.launchPath
      : runtime.launchPath((artifact ?? inspection?.artifact)!)
    : input.configuredBinaryPath;

  /** The runtime's state with `currentArtifact` as the release on offer. */
  const summarize = Effect.fnUntraced(function* (
    currentArtifact: ManagedRuntimeArtifact | undefined,
  ) {
    const latestInspection = yield* inspectManaged(currentArtifact);
    const latest = latestInspection?.status;
    const availableArtifact = currentArtifact ?? latestInspection?.artifact;
    const latestManagedInstalled = latest?.installed ?? false;
    const latestManagedSelected = latest?.selected ?? false;
    const latestVersionOutput = yield* Ref.get(latestConfiguredRuntime);
    const latestSource = resolveManagedRuntimeSource({
      hasCustomRuntime,
      configuredRuntimeHealthy: Option.isSome(latestVersionOutput),
      managedInstalled: latestManagedInstalled,
      managedSelected: latestManagedSelected,
    });
    const policy = resolveManagedRuntimePolicy({
      source: latestSource,
      artifact: availableArtifact,
      installed: latestManagedInstalled,
      installedVersion: latest?.activeVersion ?? null,
      installedArtifact: latest?.activeArtifact,
      managedInstallationAllowed,
    });
    const latestManagedVersion =
      latest?.activeVersion ?? (latestManagedInstalled ? (currentArtifact?.version ?? null) : null);
    const message =
      latestSource === "custom"
        ? `Scient is preserving the custom ${providerName} runtime configured for this account.`
        : latestSource === "system"
          ? `Scient is using the healthy ${providerName} runtime already installed on this computer.`
          : latestSource === "scient_managed"
            ? latestManagedInstalled
              ? `Scient is using an app-private, verified ${providerName} runtime.`
              : `Scient-managed ${providerName} ${latestManagedVersion ?? ""} needs repair: its executable is missing.`
            : hasCustomRuntime
              ? `Scient could not launch the custom ${providerName} runtime configured for this account. Update or clear the custom path in advanced provider settings.`
              : currentArtifact
                ? managedInstallationAllowed
                  ? currentArtifact.supportMessage
                  : input.managedInstallationLimitation
                : input.artifactPolicy
                  ? `No qualified ${providerName} release is available yet. You can use a configured executable.`
                  : `Scient does not have a qualified managed ${providerName} artifact for this computer.`;
    const executable = policy.useManagedPath
      ? (latestManagedInstalled || latestManagedSelected) && latest
        ? latest.launchPath
        : availableArtifact
          ? runtime.launchPath(availableArtifact)
          : configuredExecutable
      : configuredExecutable;
    return {
      source: latestSource,
      supportTier: policy.supportTier,
      target: targetLabel,
      // Repair is offered only with a release to repair from.
      actions: policy.actions.filter(
        (action) =>
          action !== "repair" ||
          resolveManagedRuntimeRepairArtifact({
            bundledArtifact,
            artifactPolicy,
            candidateArtifact: currentArtifact,
            activeArtifact: latest?.activeArtifact,
          }) !== undefined,
      ),
      managedVersion: latestManagedVersion,
      availableManagedVersion: policy.actions.includes("update")
        ? (availableArtifact?.version ?? null)
        : null,
      previousManagedVersion: latest?.previousVersion ?? null,
      qualifiedVersion: currentArtifact?.version ?? null,
      catalog: yield* catalogService.freshness,
      operation: null,
      message,
      ...(latestSource === "scient_managed" && !latestManagedInstalled ? { healthy: false } : {}),
      diagnostics: makeManagedProviderRuntimeDiagnostics({
        executable,
        source: latestSource,
        managedVersion: latestManagedVersion,
        homePath: input.diagnosticsHomePath,
        backend: input.diagnosticsBackend,
      }),
    } satisfies ProviderRuntimeSummary;
  });
  const getSummary = resolveCandidate(false).pipe(Effect.flatMap(summarize));

  const prepareAction = Effect.fn("ManagedProviderRuntimeActions.prepareAction")(function* (
    action: ProviderManagedRuntimeAction,
  ) {
    // Explicit download actions wait for a bounded, TTL-gated catalog refresh.
    // Routine checks and removal remain local and non-blocking.
    const candidateArtifact = yield* resolveCandidate(action !== "remove");
    const isDownload = action === "install" || action === "update" || action === "repair";
    const managedInspection = isDownload ? yield* inspectManaged(candidateArtifact) : undefined;
    const managed = managedInspection?.status;
    // The release this action installs, as planned here and as `run` installs it.
    const actionArtifact =
      action === "repair"
        ? resolveManagedRuntimeRepairArtifact({
            bundledArtifact,
            artifactPolicy,
            candidateArtifact,
            activeArtifact: managed?.activeArtifact,
          })
        : isDownload
          ? candidateArtifact
          : undefined;
    // After download, inspect the system runtime now unless managed was already selected; stale
    // instance-construction evidence cannot describe what activation replaces. Never run a disabled
    // instance's tool, leaving its system state unknown.
    const replacesUnselected = isDownload && !hasCustomRuntime && managed?.selected !== true;
    const probeAllowed = input.configuredRuntimeProbeAllowed !== false;
    if (replacesUnselected) yield* refreshConfiguredRuntime;
    // The same release decides whether the action is offered at all.
    const summary = yield* summarize(candidateArtifact);
    // A copy that was never explicitly selected is offered Repair and Update
    // while its instance is not probed. They stay available once the fresh
    // look found a healthy system runtime beside it, as the switch they are
    // (below): the download records the selection the user decided on.
    const unselectedCopyActions =
      managed?.installed === true && managed.selected !== true && !hasCustomRuntime
        ? resolveManagedRuntimePolicy({
            source: "scient_managed",
            artifact: candidateArtifact ?? managedInspection?.artifact,
            installed: true,
            installedVersion: managed.activeVersion,
            installedArtifact: managed.activeArtifact,
            managedInstallationAllowed,
          }).actions
        : [];
    if (!summary.actions.includes(action) && !unselectedCopyActions.includes(action)) {
      return yield* runtimeError(
        `The ${action} action is not available for this ${providerName} runtime.`,
      );
    }
    if (isDownload && !actionArtifact) {
      return yield* runtimeError(
        `No qualified ${providerName} artifact is available for this computer.`,
      );
    }
    const plan = {
      action,
      target: targetLabel,
      version: isDownload ? (actionArtifact?.version ?? null) : summary.managedVersion,
      downloadBytes: isDownload ? (actionArtifact?.size ?? null) : null,
      sourceLabel: input.sourceLabel,
      catalogRevision: isDownload
        ? (actionArtifact?.catalogRevision ?? "unavailable")
        : `managed-${providerSlug}:${action}:${summary.managedVersion ?? "none"}`,
      message:
        action === "remove"
          ? `Scient will remove only its app-private ${providerName} copy. Custom and system installations are untouched.`
          : action === "update"
            ? `Scient will download, verify, test, and activate ${providerName} ${actionArtifact?.version ?? ""}. The current version remains active until then.`
            : action === "repair" && summary.source === "system"
              ? `Scient will repair the private ${providerName} ${actionArtifact?.version ?? ""} release and use it after verification. The working system installation is untouched.`
              : action === "repair"
                ? `Scient will download, verify, test, and repair ${providerName} ${actionArtifact?.version ?? ""}. The current version remains active until then.`
                : `Scient will download, verify, stage, test, and activate ${providerName} ${actionArtifact?.version ?? ""}.`,
      // Install beside a system runtime, and Repair or Update of a copy that was
      // never selected, put the managed copy in use in its place (or may: a
      // disabled instance's system runtime is unknown). One decision for all:
      // both releases, compared with the release that will be installed.
      ...(replacesUnselected && (summary.source === "system" || !probeAllowed)
        ? managedRuntimeSwitchPlan({
            providerName,
            artifact: actionArtifact,
            systemVersion: systemVersionOf(yield* Ref.get(latestConfiguredRuntime)),
          })
        : {}),
    };
    return { plan, artifact: actionArtifact };
  });

  const plan: ProviderManagedRuntimeActions["plan"] = (action) =>
    prepareAction(action).pipe(Effect.map((prepared) => prepared.plan));

  const runEffect = Effect.fn("ManagedProviderRuntimeActions.run")(function* (
    action: Parameters<ProviderManagedRuntimeActions["run"]>[0],
    catalogRevision: Parameters<ProviderManagedRuntimeActions["run"]>[1],
    report: Parameters<ProviderManagedRuntimeActions["run"]>[2],
    awaitActivationWindow: NonNullable<Parameters<ProviderManagedRuntimeActions["run"]>[3]>,
  ) {
    const prepared = yield* prepareAction(action);
    const planned = prepared.plan;
    if (planned.catalogRevision !== catalogRevision) {
      return yield* runtimeError(
        `The qualified ${providerName} setup plan changed. Review it again before continuing.`,
      );
    }
    const context = yield* Effect.context<never>();
    const runFork = Effect.runForkWith(context);
    const runPromise = Effect.runPromiseWith(context);
    if (action === "remove") {
      yield* awaitActivationWindow;
      yield* report({
        status: "removing",
        message: `Removing Scient's private ${providerName} runtime.`,
      });
      yield* Effect.tryPromise({
        try: (signal) => runtime.remove({ signal }),
        catch: (cause) =>
          runtimeError(`Scient could not remove its private ${providerName} runtime.`, cause),
      });
      return;
    }
    const actionArtifact = prepared.artifact;
    if (!actionArtifact) {
      return yield* runtimeError(`No qualified ${providerName} artifact is available.`);
    }
    const worthReporting = makeManagedRuntimeProgressFilter();
    let installing: Promise<unknown> | undefined;
    yield* Effect.tryPromise({
      try: (signal) =>
        (installing = runtime.install({
          artifact: actionArtifact,
          signal,
          ...(input.qualify ? { qualify: input.qualify } : {}),
          beforeActivate: (activationSignal) =>
            runPromise(awaitActivationWindow, { signal: activationSignal }),
          onProgress: (progress) => {
            if (worthReporting(progress)) {
              runFork(report(managedRuntimeProgressReport(providerName, progress)));
            }
          },
        })),
      catch: (cause) =>
        isProviderConnectionActionError(cause)
          ? cause
          : runtimeError(managedRuntimeInstallationFailureMessage(providerName, cause), cause),
    }).pipe(
      // A cancelled install still restores the previous runtime. Sessions held back for the
      // switch must not start on files it is moving, so the cancellation waits for it.
      Effect.onInterrupt(() =>
        Effect.promise(() => (installing ?? Promise.resolve()).catch(() => undefined)).pipe(
          Effect.timeoutOption(CANCELLED_INSTALL_SETTLE_LIMIT),
          Effect.asVoid,
        ),
      ),
    );
  });

  const run: ProviderManagedRuntimeActions["run"] = (
    action,
    catalogRevision,
    report,
    awaitActivationWindow = Effect.void,
  ) => runEffect(action, catalogRevision, report, awaitActivationWindow);

  const summary = yield* getSummary.pipe(
    Effect.orElseSucceed(() => ({
      source: "unknown" as const,
      supportTier: artifact?.supportTier ?? ("unsupported" as const),
      target: targetLabel,
      actions: [],
      managedVersion: null,
      previousManagedVersion: null,
      operation: null,
      message: `Scient could not inspect managed ${providerName} runtime state.`,
    })),
  );

  return {
    effectiveBinaryPath,
    usesManagedPath: initialPolicy.useManagedPath,
    summary,
    actions: { getSummary, refreshConfiguredRuntime, plan, run },
  };
});

/** A native runtime Scient installs from a reviewed release; providers differ only in these. */
export interface NativeManagedRuntimeProvider<Settings> {
  readonly defaultBinary: string;
  readonly name: string;
  readonly slug: string;
  readonly makeRuntime: (baseDir: string) => ManagedProviderRuntime;
  readonly resolveArtifact: (target: ManagedRuntimeTarget) => ManagedRuntimeArtifact | undefined;
  readonly contractRevision: number;
  readonly sourceLabel: string;
  readonly homePath: (settings: Settings, environment: NodeJS.ProcessEnv) => string | null;
}

export const makeNativeManagedRuntimeResolution = <
  Settings extends { readonly binaryPath: string },
>(
  spanName: string,
  provider: NativeManagedRuntimeProvider<Settings>,
) =>
  Effect.fn(spanName)(function* (input: {
    readonly settings: Settings;
    readonly baseDir: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly managedInstallationAllowed: boolean;
  }): Effect.fn.Return<ManagedProviderRuntimeResolution, never> {
    const platform = yield* HostProcess.Platform;
    const arch = yield* HostProcess.Architecture;
    const target = detectTargetSafely({ platform, arch });
    const artifact = target ? provider.resolveArtifact(target) : undefined;
    const targetLabel = target ? managedRuntimeTargetKey(target) : `${platform}-${arch}`;

    return yield* makeManagedProviderRuntimeResolution({
      configuredBinaryPath: input.settings.binaryPath,
      defaultBinary: provider.defaultBinary,
      providerName: provider.name,
      providerSlug: provider.slug,
      runtime: provider.makeRuntime(input.baseDir),
      bundledArtifact: artifact,
      contractRevision: provider.contractRevision,
      targetLabel,
      environment: input.environment,
      spawner: input.spawner,
      managedInstallationAllowed: input.managedInstallationAllowed,
      sourceLabel: provider.sourceLabel,
      managedInstallationLimitation: `Scient can use a healthy ${provider.name} runtime here, but managed installation is only enabled in the local desktop app.`,
      diagnosticsHomePath: provider.homePath(input.settings, input.environment),
      diagnosticsBackend: nativeProviderRuntimeBackendLabel(platform),
    });
  });

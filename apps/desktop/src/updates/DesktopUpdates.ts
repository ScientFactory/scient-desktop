import {
  DESKTOP_UPDATE_RESTART_MARKER_FILE,
  DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE,
  DESKTOP_UPDATE_IN_PROGRESS_TTL_MS,
} from "@t3tools/contracts/desktopBootstrap";
import {
  DesktopUpdateChannelSchema,
  type DesktopRuntimeInfo,
  type DesktopUpdateActionResult,
  type DesktopUpdateChannel,
  type DesktopUpdateCheckResult,
  type DesktopUpdateState,
} from "@t3tools/contracts/ipc";
import { errorTag } from "@t3tools/shared/observability";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Exit from "effect/Exit";
// SCIENT-FORK: the launch install awaits its update check without owning it.
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { msg } from "gt-i18n";

import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopNetworkCost from "../app/DesktopNetworkCost.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopRestartTiming from "../app/DesktopRestartTiming.ts";
import * as DesktopUpdateSave from "../app/DesktopUpdateSave.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as IpcChannels from "../ipc/channels.ts";
// SCIENT-FORK:START — update outcomes and summaries for product analytics.
import * as DesktopUpdateFacts from "../scient/updateOutcomes/DesktopUpdateFacts.ts";
import * as DesktopUpdateOutcomes from "../scient/updateOutcomes/DesktopUpdateOutcomes.ts";
import * as DesktopUpdateCoordinator from "../scient/updateCoordination/DesktopUpdateCoordinator.ts";
import {
  readUpdateInstallSessionSync,
  type QuietRelaunchWindowMode,
} from "../scient/updateCoordination/session.ts";
// SCIENT-FORK:END
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopSshEnvironment from "../ssh/DesktopSshEnvironment.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import {
  normalizeDesktopUpdateReleaseNotes,
  releaseNotesOfOfferedVersion,
} from "./releaseNotes.ts";
import { isEmptyBetaFeedError, resolveDefaultDesktopUpdateChannel } from "./updateChannels.ts";
import {
  scientDesktopRuntimeUpdateFeed,
  scientDesktopUpdateFeed,
} from "@t3tools/shared/scientRelease";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { compareSemverVersions } from "@t3tools/shared/semver";
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadLost,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
  resolveNotAppliedInstallVersion,
} from "./updateMachine.ts";

const CHANNEL_CHANGE_RETRY_DELAY = Duration.seconds(1);
const CHANNEL_CHANGE_RETRIES = 30;
const AUTO_UPDATE_STARTUP_DELAY = "15 seconds";
const AUTO_UPDATE_POLL_INTERVAL = "1 hour";
const AUTO_UPDATE_RETRY_DELAY = "2 minutes";
const DOWNLOAD_RETRY_DELAY_MS = 24 * 60 * 60_000;
const DOWNLOAD_HISTORY_LIMIT = 8;
const UPDATE_CHECK_WAIT = Duration.seconds(90);
// SCIENT-FORK:START — offered updates download in the background; failures of one release retry
// on this schedule, and the last delay repeats.
const AUTO_DOWNLOAD_RETRY_DELAYS = [
  Duration.minutes(1),
  Duration.minutes(5),
  Duration.minutes(15),
  Duration.hours(1),
  Duration.hours(4),
] as const;

function autoDownloadRetryDelay(failures: number): Duration.Duration {
  const index = Math.min(Math.max(failures, 1), AUTO_DOWNLOAD_RETRY_DELAYS.length) - 1;
  return AUTO_DOWNLOAD_RETRY_DELAYS[index] ?? Duration.hours(4);
}
// SCIENT-FORK:END
// The Windows installer can take over a minute to replace the app (Defender scans the payload), and
// an old-version launch in that window is not a failed install.
const INSTALL_APPLY_GRACE_MS = 5 * 60_000;
// SCIENT-FORK:START — Quit must not hold the app open while native preparation stalls.
const QUIT_PREPARE_TIMEOUT = "5 seconds";
// Keep feed and transfer deadlines separate from local work. On Intel even a cache hit
// can take over 15 seconds: electron-updater hashes the ZIP and copies it for the next diff.
const LAUNCH_CHECK_TIMEOUT = Duration.seconds(10);
const LAUNCH_READY_TIMEOUT = Duration.seconds(15);
const MAC_CACHED_READY_TIMEOUT = Duration.seconds(45);
const LAUNCH_PREPARE_TIMEOUT = "45 seconds";
const MAC_LAUNCH_PREPARE_TIMEOUT = "2 minutes";
const LAUNCH_RECORD_TIMEOUT = Duration.seconds(5);
const READY_RENAME_RETRY = Duration.millis(100);
const LAUNCH_READY_POLL = Duration.millis(250);
export const DESKTOP_UPDATE_READY_RECORD_FILE = "desktop-update-ready.json";
const DESKTOP_UPDATE_CARD_DISMISS_FILE = "desktop-update-card-dismiss.json";
const UPDATE_READY_CARD_DISMISS_MS = 24 * 60 * 60_000;
// SCIENT-FORK:END

type UpdateAction = "check" | "download" | "install" | "install-recovery" | "channel";

interface DesktopPreparedUpdateInstallResult extends DesktopUpdateActionResult {
  readonly failed: boolean;
  readonly quitFallback?: "confirm" | "unsaved";
}

// SCIENT-FORK:START — startup recovery installs while no app window has loaded.
const noAppLoaded = (options: DesktopPreparedUpdateInstallOptions | undefined) =>
  options?.noAppLoaded ?? Effect.succeed(false);

interface DesktopPreparedUpdateInstallOptions {
  /**
   * Asked at each save barrier: true while no window has loaded the app, so none holds unsaved
   * work or can answer a save request. Asked again later, since the app can load meanwhile.
   */
  readonly noAppLoaded?: Effect.Effect<boolean>;
  readonly automatic?: {
    readonly reason: DesktopUpdateOutcomes.AutomaticInstallMode;
    readonly safe: Effect.Effect<boolean>;
    /** Preserve hidden/minimized/windowless state on quiet background relaunch. */
    readonly preserveQuietRelaunch?: boolean;
    readonly quietWindowMode?: QuietRelaunchWindowMode;
  };
  /** Completed when the lifecycle's shutdown is requested during a launch install: it stops. */
  readonly stop?: Deferred.Deferred<void>;
  /** Asked once the install holds the updater and before it starts; false gives the updater back. */
  readonly admitted?: Effect.Effect<boolean>;
  /** Wall-clock timestamp captured when the user clicked Restart in the renderer. */
  readonly clickedAtMs?: number | undefined;
}

export interface LaunchInstallInputs {
  /** Runs once an install is about to be tried. */
  readonly onAttempt: Effect.Effect<void>;
  /** The lifecycle's shutdown: its request (a Quit or a signal) is the only thing that stops it. */
  readonly shutdown: {
    readonly awaitRequest: Effect.Effect<void>;
    readonly isRequested: Effect.Effect<boolean>;
  };
  /** True once this run holds a file or link for the app, which a restart would lose. */
  readonly activationPending: Effect.Effect<boolean>;
}
// SCIENT-FORK:END

const AppUpdateYmlConfig = Schema.Record(Schema.String, Schema.String);
type AppUpdateYmlConfig = typeof AppUpdateYmlConfig.Type;

const UpdateInfo = Schema.Struct({
  version: Schema.String,
  // Malformed notes must not block update-state decoding; normalizeDesktopUpdateReleaseNotes validates separately.
  releaseNotes: Schema.optional(Schema.Unknown),
  releaseName: Schema.optional(Schema.NullOr(Schema.String)),
  // SCIENT-FORK:START — electron-updater reads feeds as YAML 1.1, so an unquoted date arrives as a
  // Date. Only release notes use it; a date that can't be read is dropped, never the offer.
  releaseDate: Schema.optional(Schema.Unknown),
  // SCIENT-FORK:END
  downloadedFile: Schema.optional(Schema.String),
});

// SCIENT-FORK:START
function releaseDateText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}
// SCIENT-FORK:END

const DownloadProgressInfo = Schema.Struct({
  percent: Schema.Number,
});
export const DESKTOP_UPDATE_INSTALL_RECORD_FILE = "desktop-update-install.json";
const DesktopUpdateInstallRecord = Schema.fromJsonString(
  Schema.Struct({
    fromVersion: Schema.String,
    targetVersion: Schema.String,
    // SCIENT-FORK:START — when the install began, so the next launch can report how long it
    // took; which attempt it was, and whether that launch's outcome was already recorded.
    startedAt: Schema.optionalKey(Schema.Number),
    attemptRef: Schema.optionalKey(Schema.String),
    outcomeReported: Schema.optionalKey(Schema.Boolean),
    // How the install began, so the next launch reports a click apart from Scient's own install.
    installMode: Schema.optionalKey(
      Schema.Literals(["click", "quit", "idle", "launch", "background-idle"]),
    ),
    // SCIENT-FORK:END
  }),
);
const decodeInstallRecord = Schema.decodeUnknownEffect(DesktopUpdateInstallRecord);
const encodeInstallRecord = Schema.encodeEffect(DesktopUpdateInstallRecord);
// SCIENT-FORK:START — an update a run finished downloading, kept across launches so the next
// launch can install it before the app loads, and analytics can tell how long it waited.
const DesktopUpdateReadyRecord = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    readySince: Schema.Number,
    downloadedFile: Schema.optionalKey(Schema.String),
    // A launch install of this version began; later launches leave it to Quit, inactivity or a click.
    launchAttempted: Schema.optionalKey(Schema.Boolean),
  }),
);
type DesktopUpdateReadyRecord = typeof DesktopUpdateReadyRecord.Type;
const decodeReadyRecord = Schema.decodeUnknownEffect(DesktopUpdateReadyRecord);
const encodeReadyRecord = Schema.encodeEffect(DesktopUpdateReadyRecord);
const DesktopUpdateCardDismissRecord = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    dismissedUntil: Schema.Number,
  }),
);
type DesktopUpdateCardDismissRecord = typeof DesktopUpdateCardDismissRecord.Type;
const decodeCardDismissRecord = Schema.decodeUnknownEffect(DesktopUpdateCardDismissRecord);
const encodeCardDismissRecord = Schema.encodeEffect(DesktopUpdateCardDismissRecord);
// SCIENT-FORK:END

// Squirrel.Mac's staged install request. Its other fields must survive the rewrite.
const SquirrelInstallState = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeSquirrelInstallState = Schema.decodeUnknownEffect(SquirrelInstallState);
const encodeSquirrelInstallState = Schema.encodeEffect(SquirrelInstallState);

// A null retry time means both attempts were used. Only an explicit retry can try again.
const DownloadAttempts = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ version: Schema.String, retryAt: Schema.NullOr(Schema.Number) })),
);
const decodeDownloadAttempts = Schema.decodeUnknownOption(DownloadAttempts);
const encodeDownloadAttempts = Schema.encodeEffect(DownloadAttempts);

const decodeAppUpdateYmlConfig = Schema.decodeUnknownEffect(AppUpdateYmlConfig);
const decodeUpdateInfo = Schema.decodeUnknownEffect(UpdateInfo);
const decodeDownloadProgressInfo = Schema.decodeUnknownEffect(DownloadProgressInfo);

const currentIsoTimestamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));

export class DesktopUpdateActionInProgressError extends Schema.TaggedError<DesktopUpdateActionInProgressError>()(
  "DesktopUpdateActionInProgressError",
  {
    action: Schema.Literals(["check", "download", "install", "channel"]),
    requestedChannel: DesktopUpdateChannelSchema,
  },
) {
  override get message(): string {
    return `Cannot change the desktop update channel to ${this.requestedChannel} while an update ${this.action} action is in progress.`;
  }
}

export class DesktopUpdateChannelPersistenceError extends Schema.TaggedError<DesktopUpdateChannelPersistenceError>()(
  "DesktopUpdateChannelPersistenceError",
  {
    channel: DesktopUpdateChannelSchema,
    cause: Schema.instanceOf(DesktopAppSettings.DesktopSettingsWriteError),
  },
) {
  override get message(): string {
    return `Failed to persist the ${this.channel} desktop update channel.`;
  }
}

export class DesktopUpdatePollerError extends Schema.TaggedError<DesktopUpdatePollerError>()(
  "DesktopUpdatePollerError",
  {
    poller: Schema.Literals(["startup", "poll", "resume"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop update ${this.poller} poller failed.`;
  }
}

export class DesktopUpdateEventHandlingError extends Schema.TaggedError<DesktopUpdateEventHandlingError>()(
  "DesktopUpdateEventHandlingError",
  {
    event: Schema.Literals(["update-available", "download-progress", "update-downloaded"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to handle desktop update ${this.event} event.`;
  }
}

export class DesktopUpdaterReportedError extends Schema.TaggedError<DesktopUpdaterReportedError>()(
  "DesktopUpdaterReportedError",
  {
    operation: Schema.Literals(["check", "download", "install", "channel", "background"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop updater ${this.operation} operation reported an error.`;
  }
}

export class DesktopUpdateUnexpectedActionError extends Schema.TaggedError<DesktopUpdateUnexpectedActionError>()(
  "DesktopUpdateUnexpectedActionError",
  {
    action: Schema.Literals(["download", "install"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop update ${this.action} action failed unexpectedly.`;
  }
}

// SCIENT-FORK:START — a check that finished without a result the app could read. Carries
// electron-updater's own code, so outcomes classify it as a feed failure.
export class DesktopUpdateUnreadableResultError extends Schema.TaggedError<DesktopUpdateUnreadableResultError>()(
  "DesktopUpdateUnreadableResultError",
  { code: Schema.Literal("ERR_UPDATER_INVALID_UPDATE_INFO") },
) {
  override get message(): string {
    return "The update check finished without update information Scient could read.";
  }
}
// SCIENT-FORK:END

export class DesktopUpdateChannelManagedError extends Schema.TaggedError<DesktopUpdateChannelManagedError>()(
  "DesktopUpdateChannelManagedError",
  {
    channel: DesktopUpdateChannelSchema,
    policyMessage: Schema.String,
  },
) {
  override get message(): string {
    return `${this.policyMessage} The ${this.channel} channel is not available.`;
  }
}

export const DesktopUpdateSetChannelError = Schema.Union([
  DesktopUpdateActionInProgressError,
  DesktopUpdateChannelPersistenceError,
  DesktopUpdateChannelManagedError,
]);
export type DesktopUpdateSetChannelError = typeof DesktopUpdateSetChannelError.Type;

export class DesktopUpdates extends Context.Service<
  DesktopUpdates,
  {
    readonly getState: Effect.Effect<DesktopUpdateState>;
    readonly isActionActive: Effect.Effect<boolean>;
    readonly stopPreparationForQuit: Effect.Effect<void>;
    readonly isInstallActive: Effect.Effect<boolean>;
    // SCIENT-FORK: avoid warning about a missing archive or a failed prior handoff.
    readonly canAutomaticallyInstall: Effect.Effect<boolean>;
    // SCIENT-FORK: finish bookkeeping for an already-authorized native install at Quit.
    /** Completes bookkeeping for a macOS update already armed by native preparation. */
    readonly finishPreparedNativeInstallOnQuit: (
      safe: Effect.Effect<boolean>,
    ) => Effect.Effect<"none" | "proceed" | "cancel" | "confirm" | "unsaved">;
    readonly subscribe: Effect.Effect<
      {
        readonly latest: DesktopUpdateState;
        readonly changes: Stream.Stream<DesktopUpdateState>;
      },
      never,
      Scope.Scope
    >;
    readonly emitState: Effect.Effect<void>;
    readonly disabledReason: Effect.Effect<Option.Option<string>>;
    readonly configure: Effect.Effect<void, never, Scope.Scope>;
    /** `minimumVersion` is a track switch's checked release; nothing older is offered after. */
    readonly setChannel: (
      channel: DesktopUpdateChannel,
      options?: { readonly minimumVersion?: string | undefined },
    ) => Effect.Effect<DesktopUpdateState, DesktopUpdateSetChannelError>;
    /** `allowDowngrade` is for a guarded track switch, which checked that older release. */
    readonly check: (
      reason: string,
      options?: { readonly allowDowngrade?: boolean },
    ) => Effect.Effect<DesktopUpdateCheckResult>;
    readonly download: Effect.Effect<DesktopUpdateActionResult>;
    /** Judges the offer its own feed refresh leaves, and transfers nothing when that is refused. */
    readonly downloadAccepted: (
      accepts: (version: string) => boolean,
    ) => Effect.Effect<DesktopUpdateActionResult>;
    readonly install: Effect.Effect<DesktopUpdateActionResult>;
    readonly installPrepared: (
      expectedVersion: string | undefined,
      // SCIENT-FORK:START — startup recovery has no loaded app whose work could need saving.
      options?: DesktopPreparedUpdateInstallOptions,
      // SCIENT-FORK:END
    ) => Effect.Effect<DesktopPreparedUpdateInstallResult>;
    // SCIENT-FORK:START — automatic installs: why an opportunity passed, and the launch install.
    /** Records why a Quit with a downloaded update left it; nothing without one. */
    readonly noteAutomaticInstallSkipped: (
      reason: DesktopUpdateOutcomes.InstallSkipReason,
    ) => Effect.Effect<void>;
    /**
     * Before the backend starts, installs an update an earlier run finished downloading, when
     * automatic installs are on and nothing opened this run waits for the app.
     */
    readonly installReadyUpdateAtLaunch: (
      launch: LaunchInstallInputs,
    ) => Effect.Effect<"none" | "skipped" | "handed-off" | "failed">;
    /** Persists a 24h inline ready-card dismissal across all windows and restarts. */
    readonly dismissReadyCard: (version: string) => Effect.Effect<DesktopUpdateState>;
    /** Records whether a downloaded release is reversibly staged and verified for fast activation. */
    readonly setPreparedForRestart: (version: string | null) => Effect.Effect<void>;
    /** Resolves the downloaded update file path for `version`, if known and present on disk. */
    readonly downloadedFileFor?: (version: string) => Effect.Effect<string | null>;
    // SCIENT-FORK:END
  }
>()("@t3tools/desktop/updates/DesktopUpdates") {}

const {
  logInfo: logUpdaterInfo,
  logWarning: logUpdaterWarning,
  logError: logUpdaterError,
} = DesktopObservability.makeComponentLogger("desktop-updater");

function redactMessage(message: string): string {
  return (message.split(/[\r\n]/, 1)[0] ?? "")
    .replace(/\b(?:https?|file):\/\/[^\s"'<>]+/gi, "[redacted URL]")
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, "[redacted credential]")
    .replace(
      /\b(?:authorization|proxy-authorization|cookie|set-cookie)\s*[:=].*$/gi,
      "[redacted header]",
    )
    .replace(
      /\b[\w-]*(?:token|password|secret|credential|api[_-]?key)[\w-]*\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "[redacted credential]",
    )
    .slice(0, 512)
    .replace(/\p{Surrogate}$/u, "");
}

function summarizeCause(cause: unknown, depth: number): string {
  if (depth >= 3) return "[truncated cause]";
  if (Cause.isCause(cause)) {
    return cause.reasons
      .slice(0, 3)
      .map((reason) =>
        reason._tag === "Fail"
          ? summarizeCause(reason.error, depth + 1)
          : reason._tag === "Die"
            ? summarizeCause(reason.defect, depth + 1)
            : "Interrupted",
      )
      .join("; ");
  }
  if (typeof cause === "string") return redactMessage(cause);
  if (typeof cause !== "object" || cause === null) return errorTag(cause);

  const error = cause as {
    readonly message?: unknown;
    readonly code?: unknown;
    readonly cause?: unknown;
  };
  const code =
    typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,127}$/.test(error.code)
      ? ` [${error.code}]`
      : "";
  const message = typeof error.message === "string" ? `: ${redactMessage(error.message)}` : "";
  const nested =
    error.cause === undefined ? "" : `; caused by ${summarizeCause(error.cause, depth + 1)}`;
  return `${errorTag(cause)}${code}${message}${nested}`;
}

export function describeUpdateErrorCause(cause: unknown): string {
  try {
    return summarizeCause(cause, 0)
      .slice(0, 1024)
      .replace(/\p{Surrogate}$/u, "");
  } catch {
    return "UnknownError";
  }
}

function parseAppUpdateYml(raw: string): Effect.Effect<Option.Option<AppUpdateYmlConfig>> {
  const entries: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const match = line.match(/^(\w+):\s*(.+)$/);
    if (match?.[1] && match[2]) {
      entries[match[1]] = match[2].trim();
    }
  }

  return decodeAppUpdateYmlConfig(entries).pipe(
    Effect.map((config) => (config.provider ? Option.some(config) : Option.none())),
    Effect.orElseSucceed(() => Option.none<AppUpdateYmlConfig>()),
  );
}

function createBaseUpdateState(
  channel: DesktopUpdateChannel,
  disabledReason: Option.Option<string>,
  manualInstall: boolean,
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
): DesktopUpdateState {
  const canCheck = Option.isNone(disabledReason);
  return {
    ...createInitialDesktopUpdateState(environment.appVersion, environment.runtimeInfo, channel),
    enabled: canCheck && !manualInstall,
    status: canCheck ? "idle" : "disabled",
    message: Option.getOrNull(disabledReason),
  };
}

function getCanRetryFromState(state: DesktopUpdateState): boolean {
  return state.availableVersion !== null || state.downloadedVersion !== null;
}

function isOffered(state: DesktopUpdateState): boolean {
  return state.status === "available" || state.status === "manual" || state.status === "downloaded";
}

function shouldBroadcastDownloadProgress(
  currentPercent: number | null,
  nextPercent: number,
): boolean {
  if (currentPercent === null) {
    return true;
  }

  const previousStep = Math.floor(currentPercent / 10);
  const nextStep = Math.floor(nextPercent / 10);
  return nextStep !== previousStep || nextPercent === 100;
}

// Distribution packages can unpack a .deb with its package-type marker intact.
// Ask dpkg about the running binary before enabling update checks or downloads.
const dpkgOwnsExecutable = Effect.fn("desktop.updates.dpkgOwnsExecutable")(
  function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const executable = yield* HostProcess.ExecutablePath;

    // Startup waits for this, and --search scans the files of every installed package.
    const packageFiles = yield* fileSystem
      .readFileString("/var/lib/dpkg/info/scient-next.list")
      .pipe(Effect.orElseSucceed(() => ""));
    const executableName = executable.slice(executable.lastIndexOf("/"));
    for (const file of packageFiles.split("\n")) {
      if (!file.endsWith(executableName)) continue;
      // dpkg records the path before symlinks such as a relocated /opt; execPath is resolved.
      const resolved = yield* fileSystem.realPath(file).pipe(Effect.orElseSucceed(() => file));
      if (resolved === executable) return true;
    }

    const code = yield* spawner.exitCode(
      // --search treats its arguments as patterns, even without a shell.
      ChildProcess.make("dpkg", ["--search", executable.replace(/[\\*?[]/g, "\\$&")], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    return code === 0;
  },
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => false),
);

function getAutoUpdateDisabledReason(args: {
  policy: DesktopUpdatePolicy.UpdatePolicy;
  isDevelopment: boolean;
  isPackaged: boolean;
  platform: NodeJS.Platform;
  canInstallLinuxPackage: boolean;
  manualInstall: boolean;
  disabledByEnv: boolean;
  hasUpdateFeedConfig: boolean;
  safetyEnvelopeEnabled: boolean;
}): string | null {
  if (args.policy.mode === "off") {
    return args.policy.message ?? "Updates are turned off on this machine.";
  }
  if (args.safetyEnvelopeEnabled && !SCIENT_DESKTOP_IDENTITY.autoUpdateEnabled) {
    return "Automatic updates are disabled by the current Scient safety policy.";
  }
  if (!args.hasUpdateFeedConfig) {
    return "Automatic updates are not available because no update feed is configured.";
  }
  if (args.isDevelopment || !args.isPackaged) {
    return "Automatic updates are only available in packaged production builds.";
  }
  if (args.disabledByEnv) {
    return "Automatic updates are disabled by the T3CODE_DISABLE_AUTO_UPDATE setting.";
  }
  if (args.manualInstall) return null;
  if (args.platform === "linux" && !args.canInstallLinuxPackage) {
    return m(
      msg(
        "If you extracted an AppImage, point your shortcut to the original AppImage. If you used a package manager, update through it.",
      ),
    );
  }
  return null;
}

function isArm64HostRunningIntelBuild(runtimeInfo: DesktopRuntimeInfo): boolean {
  return runtimeInfo.hostArch === "arm64" && runtimeInfo.appArch === "x64";
}

/** @public */
export const make = Effect.gen(function* () {
  const config = yield* DesktopConfig.DesktopConfig;
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const sshEnvironment = yield* DesktopSshEnvironment.DesktopSshEnvironment;
  const desktopState = yield* DesktopState.DesktopState;
  const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
  const restartTiming = yield* DesktopRestartTiming.DesktopRestartTiming;
  const updateSave = yield* DesktopUpdateSave.DesktopUpdateSave;
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const networkCost = yield* DesktopNetworkCost.DesktopNetworkCost;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const policy = yield* DesktopUpdatePolicy.DesktopUpdatePolicy;
  const coordinator = yield* Effect.serviceOption(
    DesktopUpdateCoordinator.DesktopUpdateCoordinator,
  );
  const withCoordinator = (
    fn: (
      service: DesktopUpdateCoordinator.DesktopUpdateCoordinator["Service"],
    ) => Effect.Effect<void>,
  ) => Option.match(coordinator, { onNone: () => Effect.void, onSome: fn });
  // Any user can set the mock flag, so it never replaces an administrator's update source.
  const mockUpdates = config.mockUpdates && policy.message === null;

  const activeUpdateActionRef = yield* Ref.make<Option.Option<UpdateAction>>(Option.none());
  const installRunningBackendsRef = yield* Ref.make<
    ReadonlyArray<DesktopBackendPool.DesktopBackendInstance>
  >([]);
  const finishedUpdateActions = yield* PubSub.unbounded<UpdateAction>();
  const updaterConfiguredRef = yield* Ref.make(false);
  const lastCheckFailedRef = yield* Ref.make(false);
  // SCIENT-FORK: Quit may end a wait but must never interrupt a workspace save or handoff.
  let preparation: { stop: Deferred.Deferred<void>; done: Deferred.Deferred<void> } | undefined;
  const nativePreparingRef = yield* Ref.make(false);
  // SCIENT-FORK:START — once the lifecycle's shutdown is requested, `quitting` is its own: no
  // postponed, failed or interrupted install clears it, and none reopens Scient.
  let shutdownRequested: Effect.Effect<boolean> = Effect.succeed(false);
  const releaseQuitting = Effect.gen(function* () {
    if (!(yield* shutdownRequested)) yield* Ref.set(desktopState.quitting, false);
  });
  // SCIENT-FORK:END
  // The installer handoff reports its own synchronous failure; the event must not race it.
  const handingOffRef = yield* Ref.make(false);
  const lastLoggedDownloadMilestoneRef = yield* Ref.make(-1);
  // SCIENT-FORK: also exclude a previous handoff during the installer's apply grace.
  const previousHandoff = yield* Ref.make(Option.none<string>());
  const notAppliedVersionRef = yield* Ref.make(Option.none<string>());
  const downloadedFileRef = yield* Ref.make(Option.none<string>());
  // SCIENT-FORK:START — the background download loop runs in configure's scope, one at a time.
  const autoDownloadScopeRef = yield* Ref.make(Option.none<Scope.Scope>());
  const autoDownloadRunningRef = yield* Ref.make(false);
  const autoDownloadBackoffRef = yield* Ref.make(
    Option.none<{
      readonly version: string | null;
      readonly failures: number;
      readonly nextAttemptAt: number;
    }>(),
  );
  /** Records a failed background download of `version` and returns the wait before a retry. */
  const scheduleDownloadRetry = Effect.fn("desktop.updates.scheduleDownloadRetry")(function* (
    version: string | null,
    failures: number,
  ) {
    const delay = autoDownloadRetryDelay(failures);
    yield* Ref.set(
      autoDownloadBackoffRef,
      Option.some({
        version,
        failures,
        nextAttemptAt: (yield* Clock.currentTimeMillis) + Duration.toMillis(delay),
      }),
    );
    return delay;
  });
  // SCIENT-FORK:END
  // The release a track switch's database check cleared. A build crosses to another track only
  // through such a switch, and never below that release: version order alone cannot tell whether
  // a Stable knows a Nightly's migrations.
  const releaseFloorRef = yield* Ref.make(Option.none<string>());
  // SCIENT-FORK:START — channels include Beta; `offerable` (below) compares against this build's.
  const runningChannel = resolveDefaultDesktopUpdateChannel(environment.appVersion);
  // SCIENT-FORK:END
  const updateStateRef = yield* Ref.make<DesktopUpdateState>(
    createInitialDesktopUpdateState(
      environment.appVersion,
      environment.runtimeInfo,
      environment.defaultDesktopSettings.updateChannel,
    ),
  );

  const stateChanges = yield* PubSub.sliding<DesktopUpdateState>(16);
  // Serialize writes and publishes against subscription so snapshots cannot overlap the first change.
  const stateMutex = yield* Semaphore.make(1);

  // SCIENT-FORK:START — commit and notify in the same order, including progress callbacks.
  const broadcast = (state: DesktopUpdateState) =>
    electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, state);
  const emitState = stateMutex.withPermits(1)(
    Ref.get(updateStateRef).pipe(Effect.flatMap(broadcast)),
  );

  // Later polls can select another provider even while the old archive stays ready.
  const downloadedSourceRef = yield* Ref.make<DesktopUpdateOutcomes.UpdateSourceKind | undefined>(
    undefined,
  );
  // SCIENT-FORK:START — shared inline ready-card 24h dismissal and early reversible staging state.
  const cardDismissPath = environment.path.join(
    environment.baseDir,
    "runtime",
    DESKTOP_UPDATE_CARD_DISMISS_FILE,
  );
  const cardDismissTempPath = `${cardDismissPath}.tmp`;
  const cardDismissRef = yield* Ref.make(Option.none<DesktopUpdateCardDismissRecord>());
  const cardDismissLock = yield* Semaphore.make(1);
  const preparedVersionRef = yield* Ref.make(Option.none<string>());

  const removeCardDismissRecord = Ref.set(cardDismissRef, Option.none()).pipe(
    Effect.andThen(
      cardDismissLock.withPermits(1)(fileSystem.remove(cardDismissPath, { force: true })),
    ),
    Effect.ignore,
  );
  const loadCardDismissRecord = Effect.gen(function* () {
    const record = yield* fileSystem
      .readFileString(cardDismissPath)
      .pipe(Effect.flatMap(decodeCardDismissRecord), Effect.option);
    if (Option.isNone(record)) return;
    const now = yield* Clock.currentTimeMillis;
    if (
      !Number.isFinite(record.value.dismissedUntil) ||
      now >= record.value.dismissedUntil ||
      compareSemverVersions(record.value.version, environment.appVersion) <= 0
    ) {
      return yield* removeCardDismissRecord;
    }
    yield* Ref.set(cardDismissRef, record);
  });
  const writeCardDismissRecord = cardDismissLock.withPermits(1)(
    Ref.get(cardDismissRef).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (record) =>
            encodeCardDismissRecord(record).pipe(
              Effect.flatMap((text) =>
                fileSystem
                  .makeDirectory(environment.path.dirname(cardDismissPath), { recursive: true })
                  .pipe(
                    Effect.andThen(fileSystem.writeFileString(cardDismissTempPath, text)),
                    Effect.andThen(
                      fileSystem
                        .rename(cardDismissTempPath, cardDismissPath)
                        .pipe(
                          Effect.retry({ times: 2, schedule: Schedule.spaced(READY_RENAME_RETRY) }),
                        ),
                    ),
                    Effect.ensuring(
                      fileSystem.remove(cardDismissTempPath, { force: true }).pipe(Effect.ignore),
                    ),
                  ),
              ),
            ),
        }),
      ),
    ),
  );
  const decorateScientUpdateState = Effect.fn("desktop.updates.decorateScientUpdateState")(
    function* (state: DesktopUpdateState) {
      const ready = yield* Ref.get(readyRecordRef);
      const dismiss = yield* Ref.get(cardDismissRef);
      const prepared = yield* Ref.get(preparedVersionRef);
      const now = yield* Clock.currentTimeMillis;
      const readySince =
        state.downloadedVersion !== null &&
        Option.isSome(ready) &&
        ready.value.version === state.downloadedVersion
          ? ready.value.readySince
          : undefined;
      const readyCardDismissedUntil =
        Option.isSome(dismiss) && dismiss.value.dismissedUntil > now
          ? dismiss.value.dismissedUntil
          : undefined;
      const preparedForRestart =
        state.downloadedVersion !== null &&
        Option.isSome(prepared) &&
        prepared.value === state.downloadedVersion
          ? true
          : undefined;
      const {
        readySince: _oldReadySince,
        readyCardDismissedUntil: _oldDismissed,
        preparedForRestart: _oldPrepared,
        ...base
      } = state;
      return {
        ...base,
        ...(readySince === undefined ? {} : { readySince }),
        ...(readyCardDismissedUntil === undefined ? {} : { readyCardDismissedUntil }),
        ...(preparedForRestart === undefined ? {} : { preparedForRestart }),
      };
    },
  );
  // SCIENT-FORK:END
  const setStateLocked = (state: DesktopUpdateState) =>
    Ref.get(preparedVersionRef).pipe(
      Effect.flatMap((prepared) =>
        Option.isSome(prepared) &&
        (state.downloadedVersion === null || prepared.value !== state.downloadedVersion)
          ? Ref.set(preparedVersionRef, Option.none())
          : Effect.void,
      ),
      Effect.andThen(decorateScientUpdateState(state)),
      Effect.tap((decorated) =>
        Ref.set(updateStateRef, decorated).pipe(
          Effect.andThen(
            decorated.downloadedVersion === null
              ? Ref.set(downloadedSourceRef, undefined)
              : Effect.void,
          ),
          Effect.andThen(PubSub.publish(stateChanges, decorated)),
        ),
      ),
    );

  const updateState = (
    f: (state: DesktopUpdateState) => DesktopUpdateState,
  ): Effect.Effect<DesktopUpdateState> =>
    stateMutex.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(updateStateRef);
        const next = f(current);
        if (next === current) return current;
        const decorated = yield* setStateLocked(next);
        yield* broadcast(decorated);
        return decorated;
      }),
    );

  const setState = (state: DesktopUpdateState): Effect.Effect<void> =>
    updateState(() => state).pipe(Effect.asVoid);
  // SCIENT-FORK:END

  const appUpdateYmlConfig = yield* fileSystem
    .readFileString(environment.appUpdateYmlPath, "utf-8")
    .pipe(
      Effect.option,
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(Option.none<AppUpdateYmlConfig>()),
          onSome: parseAppUpdateYml,
        }),
      ),
    );

  // electron-updater uses this marker to install .deb updates with dpkg.
  const hasDebMarker =
    environment.platform === "linux" && environment.isPackaged
      ? yield* fileSystem
          .readFileString(environment.path.join(environment.resourcesPath, "package-type"))
          .pipe(
            Effect.map((packageType) => packageType.trim() === "deb"),
            Effect.orElseSucceed(() => false),
          )
      : false;

  const canInstallLinuxPackage = hasDebMarker
    ? yield* dpkgOwnsExecutable()
    : Option.isSome(config.appImagePath);

  // SCIENT-FORK:START — the update an earlier run or this one finished downloading.
  const readyRecordPath = environment.path.join(
    environment.baseDir,
    "runtime",
    DESKTOP_UPDATE_READY_RECORD_FILE,
  );
  const readyRecordRef = yield* Ref.make(Option.none<DesktopUpdateReadyRecord>());
  // One writer at a time, each writing the record as it stands then, so writes land in order.
  const readyRecordLock = yield* Semaphore.make(1);
  const readyRecordTempPath = `${readyRecordPath}.tmp`;
  const removeReadyRecord = Ref.set(readyRecordRef, Option.none()).pipe(
    Effect.andThen(
      readyRecordLock.withPermits(1)(fileSystem.remove(readyRecordPath, { force: true })),
    ),
    Effect.ignore,
  );
  /** Loads the record; one for this version or an older one is spent, so it goes. */
  const loadReadyRecord = Effect.gen(function* () {
    const record = yield* fileSystem
      .readFileString(readyRecordPath)
      .pipe(Effect.flatMap(decodeReadyRecord), Effect.option);
    if (Option.isNone(record)) return;
    if (compareSemverVersions(record.value.version, environment.appVersion) <= 0) {
      return yield* removeReadyRecord;
    }
    yield* Ref.set(readyRecordRef, record);
  });
  /**
   * Writes the record as it stands when the write begins, under the lock and by replacing the file
   * whole, so an older write never lands after a newer one and a torn file is never read.
   */
  const writeReadyRecord = readyRecordLock.withPermits(1)(
    Ref.get(readyRecordRef).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (record) =>
            encodeReadyRecord(record).pipe(
              Effect.flatMap((text) =>
                fileSystem
                  .makeDirectory(environment.path.dirname(readyRecordPath), { recursive: true })
                  .pipe(
                    Effect.andThen(fileSystem.writeFileString(readyRecordTempPath, text)),
                    // Windows can hold a just-written file briefly (antivirus, indexing).
                    Effect.andThen(
                      fileSystem
                        .rename(readyRecordTempPath, readyRecordPath)
                        .pipe(
                          Effect.retry({ times: 2, schedule: Schedule.spaced(READY_RENAME_RETRY) }),
                        ),
                    ),
                    // The record itself is only ever replaced whole; a leftover temp file goes.
                    Effect.ensuring(
                      fileSystem.remove(readyRecordTempPath, { force: true }).pipe(Effect.ignore),
                    ),
                  ),
              ),
            ),
        }),
      ),
    ),
  );
  /**
   * Keeps when this version first finished downloading, across later launches. Only memory changes
   * here, so the downloaded state is never held behind a disk write; `saveReadyRecord` follows.
   */
  const rememberReady = Effect.fn("desktop.updates.rememberReady")(function* (
    version: string,
    downloadedFile: string | undefined,
  ) {
    const previous = yield* Ref.get(readyRecordRef);
    const same = Option.isSome(previous) && previous.value.version === version;
    const record: DesktopUpdateReadyRecord = {
      version,
      readySince: same ? previous.value.readySince : yield* Clock.currentTimeMillis,
      ...(downloadedFile === undefined ? {} : { downloadedFile }),
      ...(same && previous.value.launchAttempted ? { launchAttempted: true } : {}),
    };
    yield* Ref.set(readyRecordRef, Option.some(record));
  });
  const saveReadyRecord = writeReadyRecord.pipe(
    Effect.catch((error) =>
      logUpdaterWarning("Could not record the ready update.", { errorTag: error._tag }),
    ),
  );
  /**
   * Kept before a launch install begins; a launch install never starts unless this record, for
   * this version, was saved in time.
   */
  const markLaunchAttempted = Effect.fn("desktop.updates.markLaunchAttempted")(
    function* (version: string) {
      const marked = yield* Ref.modify(readyRecordRef, (ready) =>
        Option.isSome(ready) && ready.value.version === version
          ? [true, Option.some({ ...ready.value, launchAttempted: true })]
          : [false, ready],
      );
      if (!marked) return false;
      yield* writeReadyRecord;
      // A newer download can replace the record meanwhile; then this attempt was not saved.
      return Option.exists(
        yield* Ref.get(readyRecordRef),
        (ready) => ready.version === version && ready.launchAttempted === true,
      );
    },
    (effect) =>
      effect.pipe(
        Effect.timeoutOption(LAUNCH_RECORD_TIMEOUT),
        Effect.map((saved) => Option.getOrElse(saved, () => false)),
        Effect.catch((error) =>
          logUpdaterWarning("Could not record the launch install attempt.", {
            errorTag: error._tag,
          }).pipe(Effect.as(false)),
        ),
      ),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START — update outcomes and summaries for product analytics.
  const updateSourceKindRef = yield* Ref.make<DesktopUpdateOutcomes.UpdateSourceKind | undefined>(
    policy.feedUrl === undefined ? undefined : "administrator",
  );
  // electron-updater retains the provider of the last offer even when a later check
  // selected a different feed and failed. Only a new offer replaces that provider.
  const offeredSourceRef = yield* Ref.make<DesktopUpdateOutcomes.UpdateSourceKind | undefined>(
    undefined,
  );
  const downloadSource = Effect.gen(function* () {
    return (yield* Ref.get(offeredSourceRef)) ?? (yield* Ref.get(updateSourceKindRef));
  });
  const outcomes = yield* DesktopUpdateOutcomes.make({
    facts: yield* Effect.serviceOption(DesktopUpdateFacts.DesktopUpdateFacts),
    packageKind: DesktopUpdateOutcomes.updatePackageKind({
      platform: environment.platform,
      appImage: Option.isSome(config.appImagePath),
      debPackage: hasDebMarker,
    }),
    sourceKind: Ref.get(updateSourceKindRef),
    downloadSource,
    installSource: Ref.get(downloadedSourceRef),
    policyOff: policy.mode === "off",
    readySince: (version) =>
      Ref.get(readyRecordRef).pipe(
        Effect.map((ready) =>
          Option.isSome(ready) && ready.value.version === version
            ? ready.value.readySince
            : undefined,
        ),
      ),
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Scient's mirror with GitHub, where every release is published, behind it.
  // The channel whose Scient feed is selected; none while an administrator's feed or mocks decide.
  const scientFeedChannelRef = yield* Ref.make(Option.none<DesktopUpdateChannel>());
  // After the mirror fails a download, the rest of this run updates from GitHub.
  const mirrorSkippedRef = yield* Ref.make(false);
  // electron-updater downloads from the feed its last answered check used, so after the mirror
  // fails a download, GitHub must answer a check before the next download leaves the mirror.
  const gitHubCheckOwedRef = yield* Ref.make(false);
  const useScientFeed = Effect.fn("desktop.updates.useScientFeed")(function* (
    channel: DesktopUpdateChannel,
    source: "mirror" | "github",
  ) {
    const feed =
      source === "mirror"
        ? scientDesktopRuntimeUpdateFeed(channel)
        : scientDesktopUpdateFeed(channel);
    yield* electronUpdater.setFeedURL(feed);
    // Outcomes read the feed actually selected, including after a track switch or a fallback.
    yield* Ref.set(
      updateSourceKindRef,
      DesktopUpdateOutcomes.updateSourceKind({
        administratorFeed: false,
        defaultProvider: feed.provider,
      }),
    );
  });
  const mirrorChannel = Effect.map(Ref.get(scientFeedChannelRef), (channel) =>
    Option.filter(channel, (value) => scientDesktopRuntimeUpdateFeed(value).provider === "generic"),
  );
  // One check: the mirror first, then GitHub when the mirror fails or was skipped.
  const checkWithGitHubFallback = Effect.gen(function* () {
    const channel = yield* mirrorChannel;
    if (Option.isNone(channel)) return yield* electronUpdater.checkForUpdates(manualInstall);
    if (!(yield* Ref.get(mirrorSkippedRef))) {
      yield* useScientFeed(channel.value, "mirror");
      const answered = yield* electronUpdater.checkForUpdates(manualInstall).pipe(
        Effect.as(true),
        Effect.catchTags({
          ElectronUpdaterCheckForUpdatesError: (error) =>
            logUpdaterWarning("update mirror check failed; checking GitHub", {
              cause: describeUpdateErrorCause(error.cause),
            }).pipe(Effect.as(false)),
        }),
      );
      if (answered) return;
    }
    yield* useScientFeed(channel.value, "github");
    const result = yield* electronUpdater.checkForUpdates(manualInstall);
    yield* Ref.set(gitHubCheckOwedRef, false);
    return result;
  });
  const gitHubCheckOwed = Effect.gen(function* () {
    if (Option.isNone(yield* mirrorChannel)) return false;
    return yield* Ref.get(gitHubCheckOwedRef);
  });
  // A download the mirror failed leaves the next checks and downloads to GitHub.
  const skipMirrorAfterDownloadFailure = Effect.gen(function* () {
    if (Option.isNone(yield* mirrorChannel)) return;
    if ((yield* downloadSource) !== "scient_mirror") return;
    yield* Ref.set(mirrorSkippedRef, true);
    yield* Ref.set(gitHubCheckOwedRef, true);
    yield* logUpdaterWarning("update mirror download failed; using GitHub for this run");
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Scient's official builds read its Stable or Beta release repository.
  const officialFeed = Option.exists(appUpdateYmlConfig, (feed) =>
    (["latest", "beta"] as const).some((channel) => {
      const official = scientDesktopUpdateFeed(channel);
      return (
        feed.provider === official.provider &&
        feed.owner === official.owner &&
        feed.repo === official.repo
      );
    }),
  );
  // SCIENT-FORK:END
  // AUR also unpacks AppImages. Leave system-owned copies to their package manager.
  const userId = yield* HostProcess.UserId;
  const manualInstall =
    (mockUpdates || officialFeed) &&
    environment.platform === "linux" &&
    environment.isPackaged &&
    !hasDebMarker &&
    Option.isNone(config.appImagePath) &&
    policy.message === null &&
    policy.feedUrl === undefined &&
    userId !== undefined &&
    userId !== 0 &&
    (yield* fileSystem.stat(environment.path.join(environment.resourcesPath, "..", "AppRun")).pipe(
      Effect.map((info) => info.type === "File" && Option.contains(info.uid, userId)),
      Effect.orElseSucceed(() => false),
    ));

  const resolveDisabledReason = Effect.sync(() => {
    return Option.fromNullishOr(
      getAutoUpdateDisabledReason({
        policy,
        isDevelopment: environment.isDevelopment,
        isPackaged: environment.isPackaged,
        platform: environment.platform,
        canInstallLinuxPackage,
        manualInstall,
        disabledByEnv: config.disableAutoUpdate,
        hasUpdateFeedConfig:
          Option.isSome(appUpdateYmlConfig) || mockUpdates || policy.feedUrl !== undefined,
        safetyEnvelopeEnabled: environment.safetyEnvelopeEnabled,
      }),
    );
  });

  // Without nightly, an install on that channel stays put until its user picks stable: moving it
  // silently would be a downgrade nobody asked for, and checking nightly would break the policy.
  const channelBlockedReason = (channel: DesktopUpdateChannel): Option.Option<string> =>
    channel === "nightly" && !policy.allowNightly
      ? Option.some(
          `${policy.message ?? "Nightly updates are turned off on this machine."} Switch to the stable channel to keep getting updates.`,
        )
      : Option.none();

  // SCIENT-FORK:START — channels include Beta. Without a floor, a build newer than this app is
  // still offered across tracks, as before the floor: Stable → Beta offers the newer Beta right
  // away, and Beta → Stable waits for a Stable at least as new as the installed Beta.
  const offerable = (version: string, state: DesktopUpdateState) =>
    Ref.get(releaseFloorRef).pipe(
      Effect.map((floor) => {
        if (resolveDefaultDesktopUpdateChannel(version) !== state.channel) return false;
        if (Option.isSome(floor) && compareSemverVersions(version, floor.value) < 0) return false;
        // Manual checks follow the saved track without a reinstall or a downgrade.
        if (manualInstall) return compareSemverVersions(version, environment.appVersion) > 0;
        return (
          Option.isSome(floor) ||
          runningChannel === state.channel ||
          compareSemverVersions(version, environment.appVersion) > 0
        );
      }),
    );
  // SCIENT-FORK:END

  // SCIENT-FORK:START — no off-track notice. Without a floor, Scient still offers a newer build of
  // the saved track to a build from another one (see `offerable`), so no offer means up to date.
  const noOfferState = (state: DesktopUpdateState, checkedAt: string) =>
    Effect.succeed(reduceDesktopUpdateStateOnNoUpdate(state, checkedAt));
  // SCIENT-FORK:END

  const resolveStateDisabledReason = (channel: DesktopUpdateChannel) =>
    resolveDisabledReason.pipe(Effect.map(Option.orElse(() => channelBlockedReason(channel))));

  const activeUpdateAction = Ref.get(activeUpdateActionRef);
  const installerReserved = activeUpdateAction.pipe(
    Effect.map(
      (action) =>
        Option.isSome(action) &&
        (action.value === "install" || action.value === "install-recovery"),
    ),
  );

  const tryStartUpdateAction = (action: UpdateAction): Effect.Effect<boolean> =>
    Ref.modify(activeUpdateActionRef, (activeAction) =>
      Option.isSome(activeAction) ? [false, activeAction] : [true, Option.some(action)],
    );

  const tryStartChannelChange = Ref.modify(activeUpdateActionRef, (activeAction) =>
    Option.isSome(activeAction)
      ? [activeAction, activeAction]
      : [Option.none<UpdateAction>(), Option.some<UpdateAction>("channel")],
  );

  const finishUpdateAction = (action: UpdateAction): Effect.Effect<void> =>
    Ref.modify(activeUpdateActionRef, (activeAction) => {
      const finished = Option.isSome(activeAction) && activeAction.value === action;
      return [finished, finished ? Option.none() : activeAction] as const;
    }).pipe(
      Effect.flatMap((finished) =>
        finished
          ? PubSub.publish(finishedUpdateActions, action).pipe(
              // SCIENT-FORK: a finished action can leave an offer that nothing is downloading yet.
              Effect.andThen(Effect.suspend(() => startAutoDownload)),
            )
          : Effect.void,
      ),
    );

  // Re-runs admit after each finished action, so a caller waiting on a check decides on its result.
  const admitAfterCheck = Effect.fn("desktop.updates.admitAfterCheck")(function* (
    admit: Effect.Effect<"admitted" | "refused" | "wait-for-check">,
  ) {
    const actionCompletions = yield* PubSub.subscribe(finishedUpdateActions);
    let admission = yield* stateMutex.withPermits(1)(admit);
    while (admission === "wait-for-check") {
      const finishedAction = yield* PubSub.take(actionCompletions).pipe(
        Effect.timeoutOption(UPDATE_CHECK_WAIT),
      );
      admission = Option.isNone(finishedAction)
        ? "refused"
        : yield* stateMutex.withPermits(1)(admit);
    }
    return admission;
  });

  const applyAutoUpdaterChannel = Effect.fn("desktop.updates.applyAutoUpdaterChannel")(function* (
    channel: DesktopUpdateChannel,
  ) {
    yield* Effect.annotateCurrentSpan({ channel });
    const allowsPrerelease = channel === "beta";
    // SCIENT-FORK: Stable/Beta use Scient's mirror; an administrator's feed wins on every channel.
    if (!config.mockUpdates && policy.feedUrl === undefined) {
      yield* Ref.set(scientFeedChannelRef, Option.some(channel));
      yield* useScientFeed(channel, (yield* Ref.get(mirrorSkippedRef)) ? "github" : "mirror");
    }
    yield* electronUpdater.setChannel(channel);
    yield* electronUpdater.setAllowPrerelease(allowsPrerelease);
    // An older build can lack migrations this one ran. Only checks for a track switch may offer
    // one.
    yield* electronUpdater.setAllowDowngrade(false);
    yield* electronUpdater.setFullChangelog(allowsPrerelease);
    yield* logUpdaterInfo("using update channel", {
      channel,
      allowPrerelease: allowsPrerelease,
      fullChangelog: allowsPrerelease,
    });
  });

  // The flag is shared updater state, so callers flip it only while holding a reservation.
  const runUpdaterCheck = Effect.fn("desktop.updates.runUpdaterCheck")(function* (
    allowDowngrade: boolean,
  ) {
    const restoreDowngrade = yield* electronUpdater.allowDowngrade;
    if (allowDowngrade && !manualInstall) yield* electronUpdater.setAllowDowngrade(true);
    // SCIENT-FORK: a mirror that cannot answer leaves the check to GitHub.
    return yield* checkWithGitHubFallback.pipe(
      Effect.ensuring(electronUpdater.setAllowDowngrade(restoreDowngrade).pipe(Effect.ignore)),
    );
  });

  const checkForUpdates = Effect.fn("desktop.updates.checkForUpdates")(function* (
    reason: string,
    actionReservation: "acquire" | "held" = "acquire",
    allowDowngrade = false,
  ) {
    yield* Effect.annotateCurrentSpan({ reason });
    if (yield* Ref.get(desktopState.quitting)) return false;
    if (!(yield* Ref.get(updaterConfiguredRef))) return false;
    if ((yield* electronUpdater.authorizedNativeVersion) !== null) return false;

    const state = yield* Ref.get(updateStateRef);
    // A configured updater is disabled only by a channel the managed policy blocks.
    if (state.status === "disabled") return false;
    if (state.status === "downloading") {
      yield* logUpdaterInfo("skipping update check while update is active", {
        reason,
        status: state.status,
      });
      return false;
    }

    if (actionReservation === "acquire" && !(yield* tryStartUpdateAction("check"))) {
      yield* logUpdaterInfo("skipping update check while another update action runs", { reason });
      return false;
    }

    const check = Effect.gen(function* () {
      // An offer stays on screen while re-checking, so finding it again changes nothing.
      if (!isOffered(state)) {
        yield* setState(reduceDesktopUpdateStateOnCheckStart(state, yield* currentIsoTimestamp));
      }
      yield* logUpdaterInfo("checking for updates", { reason });
      // SCIENT-FORK: a previous fallback is not necessarily where this check starts.
      const initialSource = Option.isSome(yield* mirrorChannel)
        ? (yield* Ref.get(mirrorSkippedRef))
          ? "github"
          : "scient_mirror"
        : yield* Ref.get(updateSourceKindRef);
      yield* outcomes.checkStarted(reason, initialSource);

      // The release a guarded switch cleared stays on offer until this build leaves its track.
      const switchPending =
        state.channel !== runningChannel && Option.isSome(yield* Ref.get(releaseFloorRef));
      return yield* runUpdaterCheck(allowDowngrade || switchPending).pipe(
        Effect.andThen(Ref.set(lastCheckFailedRef, false)),
        Effect.as(true),
        // SCIENT-FORK: the updater's events applied the check's result before it resolved.
        Effect.tap(() => Ref.get(updateStateRef).pipe(Effect.flatMap(outcomes.checkFinished))),
        Effect.catchTags({
          ElectronUpdaterCheckForUpdatesError: Effect.fn(
            "desktop.updates.handleCheckForUpdatesFailure",
          )(function* (error) {
            if (state.channel === "beta" && isEmptyBetaFeedError(error.cause)) {
              const checkedAt = yield* currentIsoTimestamp;
              yield* updateState((current) =>
                reduceDesktopUpdateStateOnNoUpdate(current, checkedAt),
              );
              yield* logUpdaterInfo("no beta releases published yet");
              // SCIENT-FORK: an empty Beta feed is a completed check.
              yield* Ref.set(lastCheckFailedRef, false);
              yield* outcomes.checkFinished(yield* Ref.get(updateStateRef));
              return true;
            }
            yield* Ref.set(lastCheckFailedRef, true);
            const failedAt = yield* currentIsoTimestamp;
            yield* updateState((current) =>
              // A failed check does not withdraw the offer an earlier check found.
              current.status === "available" || current.status === "manual"
                ? { ...current, checkedAt: failedAt }
                : reduceDesktopUpdateStateOnCheckFailure(current, error.message, failedAt),
            );
            // SCIENT-FORK: the rejected check, not the updater's matching error event, is its outcome.
            yield* outcomes.checkFailed(error.cause);
            yield* logUpdaterError(error.message, {
              errorTag: error._tag,
              cause: describeUpdateErrorCause(error.cause),
              channel: error.channel,
            });
            return true;
          }),
        }),
      );
    });

    return yield* actionReservation === "held"
      ? check
      : check.pipe(
          Effect.onInterrupt(() => setState(state)),
          Effect.ensuring(finishUpdateAction("check")),
        );
  });

  const failDownload = Effect.fn("desktop.updates.failDownload")(function* (message: string) {
    yield* updateState((current) => reduceDesktopUpdateStateOnDownloadFailure(current, message));
    yield* logUpdaterWarning(message);
  });

  const updateRestartMarkerDir = environment.path.join(environment.baseDir, "runtime");

  const updateDownloadAttempts = Effect.fn("desktop.updates.updateDownloadAttempts")(
    function* (path: string, version: string, action: "background" | "explicit" | "complete") {
      const attempts = yield* fileSystem.readFileString(path).pipe(
        Effect.map(decodeDownloadAttempts),
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
        Effect.map(Option.getOrElse(() => [])),
      );
      const previous = attempts.find((attempt) => attempt.version === version);
      const remaining = attempts.filter((attempt) => attempt.version !== version);
      if (action !== "complete") {
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        if (
          action === "background" &&
          previous &&
          (previous.retryAt === null || now < previous.retryAt)
        ) {
          return false;
        }
        // A lagging mirror can alternate between failed offers. Keep each one's retry budget.
        remaining.unshift({ version, retryAt: previous ? null : now + DOWNLOAD_RETRY_DELAY_MS });
      }
      if (remaining.length === 0) {
        yield* fileSystem.remove(path, { force: true });
        return true;
      }
      yield* fileSystem.makeDirectory(updateRestartMarkerDir, { recursive: true });
      const contents = yield* encodeDownloadAttempts(remaining.slice(0, DOWNLOAD_HISTORY_LIMIT));
      yield* fileSystem.writeFileString(`${path}.tmp`, contents);
      yield* fileSystem.rename(`${path}.tmp`, path);
      return true;
    },
    (effect) =>
      effect.pipe(
        Effect.catch((error) =>
          logUpdaterWarning("Could not track the update download.", { errorTag: error._tag }).pipe(
            Effect.as(false),
          ),
        ),
      ),
  );

  // A poll already checked the feed. Only explicit downloads and missing-file recovery refresh it.
  const downloadAvailableUpdate = Effect.fn("desktop.updates.downloadAvailableUpdate")(function* (
    source: "background" | "explicit",
    minimumVersion?: string,
    accepts?: (version: string) => boolean,
  ) {
    const admission = yield* Effect.scoped(
      admitAfterCheck(
        Effect.gen(function* () {
          const state = yield* Ref.get(updateStateRef);
          if (
            !state.enabled ||
            !(yield* Ref.get(updaterConfiguredRef)) ||
            state.status !== "available"
          ) {
            return "refused" as const;
          }
          const activeAction = yield* Ref.get(activeUpdateActionRef);
          if (Option.isSome(activeAction)) {
            return activeAction.value === "check"
              ? ("wait-for-check" as const)
              : ("refused" as const);
          }
          return (yield* tryStartUpdateAction("download"))
            ? ("admitted" as const)
            : ("refused" as const);
        }),
      ),
    );
    if (admission === "refused") {
      return { accepted: false, completed: false };
    }

    const offered = yield* Ref.get(updateStateRef);
    let state = offered;
    // SCIENT-FORK: electron-updater downloads from the feed its last answered check used, so a
    // retry after a failed mirror download first finds the update on GitHub, until GitHub answers.
    const refreshFromGitHub = source !== "explicit" && (yield* gitHubCheckOwed);
    return yield* Effect.gen(function* () {
      if (source === "explicit" || refreshFromGitHub) {
        // electron-updater downloads what its last check found, which can be hours old.
        yield* logUpdaterInfo("checking for updates", { reason: "download" });
        // SCIENT-FORK: Scient's channels (with Beta) come from its own version parser.
        const checked = yield* runUpdaterCheck(offered.channel !== runningChannel).pipe(
          Effect.as(true),
          // A failed check keeps electron-updater's earlier result, so the known offer still downloads.
          Effect.catchTags({
            ElectronUpdaterCheckForUpdatesError: (error) =>
              logUpdaterWarning(error.message, {
                errorTag: error._tag,
                cause: describeUpdateErrorCause(error.cause),
              }).pipe(Effect.as(false)),
          }),
        );
        // That earlier result can be older than the version a recovery must restore.
        if (!checked && minimumVersion !== undefined) {
          yield* failDownload(`Could not check for ${minimumVersion} again.`);
          return { accepted: true, completed: false };
        }
      }
      state = yield* Ref.get(updateStateRef);
      if (
        minimumVersion !== undefined &&
        (state.status !== "available" ||
          state.availableVersion === null ||
          compareSemverVersions(state.availableVersion, minimumVersion) < 0)
      ) {
        yield* failDownload(`The update feed no longer offers ${minimumVersion}.`);
        return { accepted: true, completed: false };
      }
      if (state.status !== "available" || state.availableVersion === null) {
        return { accepted: true, completed: false };
      }
      if (accepts !== undefined && !accepts(state.availableVersion)) {
        return { accepted: true, completed: false };
      }
      const attemptPath = environment.path.join(
        updateRestartMarkerDir,
        `desktop-update-download-${state.channel}`,
      );
      // Record before transferring bytes. A quit or crash can skip every failure handler.
      // SCIENT-FORK:START — the only background caller is the auto-download loop, which keeps its
      // own per-release retry schedule; a decline here would make it spin, so attempts are only
      // recorded.
      yield* updateDownloadAttempts(attemptPath, state.availableVersion, source);
      // SCIENT-FORK:END
      yield* setState(reduceDesktopUpdateStateOnDownloadStart(state));
      // SCIENT-FORK: a download that never ends still counts as started.
      yield* outcomes.downloadStarted(state.availableVersion);
      yield* electronUpdater.setDisableDifferentialDownload(
        isArm64HostRunningIntelBuild(environment.runtimeInfo),
      );
      yield* logUpdaterInfo("downloading update");
      yield* electronUpdater.downloadUpdate;
      // A later launch can let electron-updater validate and reuse its completed cache entry.
      yield* updateDownloadAttempts(attemptPath, state.availableVersion, "complete");
      // SCIENT-FORK: one outcome per download.
      yield* outcomes.downloadCompleted;
      return { accepted: true, completed: true };
    }).pipe(
      Effect.catchTags({
        ElectronUpdaterDownloadUpdateError: Effect.fn("desktop.updates.handleDownloadFailure")(
          function* (error) {
            const cause = describeUpdateErrorCause(error.cause);
            yield* updateState((current) =>
              reduceDesktopUpdateStateOnDownloadFailure(current, `${error.message} ${cause}`),
            );
            // SCIENT-FORK: one outcome per download.
            yield* outcomes.downloadFailed(error.cause);
            // SCIENT-FORK: the next attempt downloads from GitHub.
            yield* skipMirrorAfterDownloadFailure;
            yield* logUpdaterError(error.message, {
              errorTag: error._tag,
              cause,
              channel: error.channel,
            });
            return { accepted: true, completed: false };
          },
        ),
      }),
      Effect.onInterrupt(() =>
        updateState((current) => (current.status === "downloading" ? state : current)).pipe(
          Effect.asVoid,
        ),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        const error = new DesktopUpdateUnexpectedActionError({ action: "download", cause });
        return Effect.gen(function* () {
          yield* updateState((current) =>
            reduceDesktopUpdateStateOnDownloadFailure(current, error.message),
          );
          // SCIENT-FORK: one outcome per download.
          yield* outcomes.downloadFailed(error);
          yield* logUpdaterError(error.message, {
            errorTag: error._tag,
            cause: describeUpdateErrorCause(error.cause),
            action: error.action,
          });
          return { accepted: true, completed: false };
        });
      }),
      Effect.ensuring(finishUpdateAction("download")),
    );
  });

  // SCIENT-FORK:START — an offered update downloads in the background, so the user's only step is
  // the restart. The loop takes the same action reservation as a user's download, so checks,
  // installs, channel changes and remote requests stay exclusive with it.
  const autoDownloadWanted = Effect.gen(function* () {
    if (yield* Ref.get(desktopState.quitting)) return false;
    if (!(yield* Ref.get(updaterConfiguredRef))) return false;
    const state = yield* Ref.get(updateStateRef);
    return (
      state.status === "available" &&
      state.availableVersion !== Option.getOrNull(yield* Ref.get(previousHandoff))
    );
  });

  const autoDownloadLoop = Effect.scoped(
    Effect.gen(function* () {
      const actionCompletions = yield* PubSub.subscribe(finishedUpdateActions);
      const stateUpdates = yield* PubSub.subscribe(stateChanges);
      while (yield* autoDownloadWanted) {
        const version = (yield* Ref.get(updateStateRef)).availableVersion;
        const backoff = yield* Ref.get(autoDownloadBackoffRef);
        const now = yield* Clock.currentTimeMillis;
        if (
          Option.isSome(backoff) &&
          backoff.value.version === version &&
          now < backoff.value.nextAttemptAt
        ) {
          // Wait out this release's retry delay, but a different offer starts at once.
          const offerChanged = Effect.gen(function* () {
            while (true) {
              const next = yield* PubSub.take(stateUpdates);
              if (next.status !== "available" || next.availableVersion !== version) return;
            }
          });
          yield* Effect.raceFirst(
            Effect.sleep(Duration.millis(backoff.value.nextAttemptAt - now)),
            offerChanged,
          );
          continue;
        }
        // The offer stays on screen, so the user can still download it by hand. Looks again after
        // the next check, as T3's poll does.
        if (yield* networkCost.isMetered()) {
          yield* logUpdaterInfo("skipping background download on a metered network", { version });
          yield* PubSub.take(actionCompletions).pipe(
            Effect.timeoutOption(AUTO_UPDATE_POLL_INTERVAL),
          );
          continue;
        }
        // A retry refreshes the feed before trusting a cached archive again.
        const result = yield* downloadAvailableUpdate(
          Option.isSome(backoff) ? "explicit" : "background",
        ).pipe(Effect.provideService(DesktopUpdateOutcomes.CurrentUpdateTrigger, "background"));
        if (result.completed) {
          yield* Ref.set(autoDownloadBackoffRef, Option.none());
          return;
        }
        if (!result.accepted) {
          // Another update action holds the updater; try again once one finishes.
          yield* PubSub.take(actionCompletions).pipe(Effect.timeoutOption(UPDATE_CHECK_WAIT));
          continue;
        }
        // Failures count per release, so a check or a restart of this loop never resets them.
        const failures =
          Option.isSome(backoff) && backoff.value.version === version
            ? backoff.value.failures + 1
            : 1;
        const delay = yield* scheduleDownloadRetry(version, failures);
        yield* logUpdaterInfo("background update download failed; retrying later", {
          version,
          failures,
          retryInMs: Duration.toMillis(delay),
        });
      }
    }),
  ).pipe(Effect.withSpan("desktop.updates.autoDownload"));

  const startAutoDownload: Effect.Effect<void> = Effect.suspend(() =>
    Effect.gen(function* () {
      const scope = yield* Ref.get(autoDownloadScopeRef);
      if (Option.isNone(scope) || !(yield* autoDownloadWanted)) return;
      const claimed = yield* Ref.modify(autoDownloadRunningRef, (running) => [!running, true]);
      if (!claimed) return;
      yield* autoDownloadLoop.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : logUpdaterError("Background update download stopped unexpectedly.", {
                cause: describeUpdateErrorCause(cause),
              }),
        ),
        // A trigger that arrived while this loop was exiting found it still running; look again.
        Effect.ensuring(
          Ref.set(autoDownloadRunningRef, false).pipe(
            Effect.andThen(Effect.suspend(() => startAutoDownload)),
          ),
        ),
        Effect.forkIn(scope.value),
      );
    }),
  ).pipe(Effect.ignore);
  // SCIENT-FORK:END

  const updateRestartMarkerPath = environment.path.join(
    updateRestartMarkerDir,
    DESKTOP_UPDATE_RESTART_MARKER_FILE,
  );
  const writeUpdateRestartMarker = fileSystem
    .makeDirectory(updateRestartMarkerDir, { recursive: true })
    .pipe(
      Effect.andThen(fileSystem.writeFileString(updateRestartMarkerPath, "")),
      Effect.catch((error) =>
        logUpdaterWarning("Could not write the update restart marker.", { errorTag: error._tag }),
      ),
    );

  const updateInProgressMarkerPath = environment.path.join(
    updateRestartMarkerDir,
    DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE,
  );
  const encodeUpdateMarker = Schema.encodeEffect(
    Schema.fromJsonString(Schema.Struct({ startedAt: Schema.Number, expiresAt: Schema.Number })),
  );
  const updateInProgressTempPath = `${updateInProgressMarkerPath}.tmp`;
  const writeUpdateInProgressMarker = Effect.gen(function* () {
    const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
    const contents = yield* encodeUpdateMarker({
      startedAt,
      expiresAt: startedAt + DESKTOP_UPDATE_IN_PROGRESS_TTL_MS,
    });
    yield* fileSystem.writeFileString(updateInProgressTempPath, contents);
    yield* fileSystem.rename(updateInProgressTempPath, updateInProgressMarkerPath);
  }).pipe(
    Effect.ensuring(
      fileSystem.remove(updateInProgressTempPath, { force: true }).pipe(Effect.ignore),
    ),
    Effect.catch((error) =>
      logUpdaterWarning("Could not write the update-in-progress marker.", { errorTag: error._tag }),
    ),
  );
  // Squirrel.Mac renames the .app to match the update's executable, which differs per channel and
  // label, then relaunches from the old path and fails. Its installer rereads this file after quit.
  const keepMacAppName = Effect.gen(function* () {
    const statePath = environment.path.join(
      environment.homeDirectory,
      "Library/Caches",
      `${environment.appUserModelId}.ShipIt`,
      "ShipItState.plist",
    );
    const tempPath = `${statePath}.t3.tmp`;
    const state = yield* fileSystem
      .readFileString(statePath)
      .pipe(Effect.flatMap(decodeSquirrelInstallState));
    const contents = yield* encodeSquirrelInstallState({ ...state, useUpdateBundleName: false });
    yield* fileSystem
      .writeFileString(tempPath, contents)
      .pipe(
        Effect.andThen(fileSystem.rename(tempPath, statePath)),
        Effect.ensuring(fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore)),
      );
  }).pipe(
    Effect.catch((error) =>
      logUpdaterWarning("Could not keep the installed macOS app name.", { errorTag: error._tag }),
    ),
  );
  const removeUpdateInProgressMarker = fileSystem
    .remove(updateInProgressMarkerPath, { force: true })
    .pipe(Effect.ignore);

  // Failed or interrupted installs leave no replacement backend; later quits must release the tunnel.
  const removeUpdateRestartMarker = fileSystem
    .remove(updateRestartMarkerPath, { force: true })
    .pipe(Effect.ignore);

  const installRecordPath = environment.path.join(
    updateRestartMarkerDir,
    DESKTOP_UPDATE_INSTALL_RECORD_FILE,
  );
  // SCIENT-FORK:START — the record also names the install attempt.
  const saveInstallRecord = (record: typeof DesktopUpdateInstallRecord.Type) =>
    encodeInstallRecord(record).pipe(
      Effect.flatMap((text) => fileSystem.writeFileString(installRecordPath, text)),
      Effect.catch((error) =>
        logUpdaterWarning("Could not record the update install.", { errorTag: error._tag }),
      ),
    );
  const writeInstallRecord = (
    targetVersion: string,
    attemptRef: string | undefined,
    installMode: DesktopUpdateOutcomes.InstallMode,
  ) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((startedAt) =>
        saveInstallRecord({
          fromVersion: environment.appVersion,
          targetVersion,
          startedAt,
          ...(attemptRef === undefined ? {} : { attemptRef }),
          installMode,
        }),
      ),
    );
  // SCIENT-FORK:END
  const removeInstallRecord = fileSystem
    .remove(installRecordPath, { force: true })
    .pipe(Effect.ignore);

  // SCIENT-FORK:START — an install that reached its target reports how long it took, from the
  // install's start to this launch (time the app stayed closed included).
  const logAppliedInstall = (record: typeof DesktopUpdateInstallRecord.Type) =>
    record.targetVersion === environment.appVersion && record.fromVersion !== record.targetVersion
      ? Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) =>
            logUpdaterInfo("update applied", {
              fromVersion: record.fromVersion,
              targetVersion: record.targetVersion,
              platform: environment.platform,
              appArch: environment.runtimeInfo.appArch,
              ...(record.startedAt === undefined
                ? {}
                : { installToLaunchMs: Math.max(0, now - record.startedAt) }),
            }),
          ),
        )
      : Effect.void;
  // A record that did not apply stays for the next launch's notice, so it is reported once.
  const reportInstall = (record: typeof DesktopUpdateInstallRecord.Type) =>
    logAppliedInstall(record).pipe(
      Effect.andThen(
        record.outcomeReported === true
          ? Effect.void
          : outcomes
              .applied(record, environment.appVersion)
              .pipe(
                Effect.andThen(
                  DesktopUpdateOutcomes.applyOutcome(record, environment.appVersion) ===
                    "not-applied"
                    ? saveInstallRecord({ ...record, outcomeReported: true })
                    : Effect.void,
                ),
              ),
      ),
    );
  // SCIENT-FORK:END

  const readNotAppliedInstall = Effect.gen(function* () {
    const record = yield* fileSystem
      .readFileString(installRecordPath)
      .pipe(Effect.flatMap(decodeInstallRecord), Effect.option);
    const version = Option.flatMap(record, (value) =>
      Option.fromNullishOr(resolveNotAppliedInstallVersion(value, environment.appVersion)),
    );
    if (Option.isNone(record) || Option.isNone(version)) {
      // SCIENT-FORK: the outcome of the install a previous run handed over.
      if (Option.isSome(record)) yield* reportInstall(record.value);
      yield* removeInstallRecord;
      return { version, pendingMs: 0 };
    }
    const { startedAt } = record.value;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const pendingMs =
      startedAt === undefined || !Number.isFinite(startedAt)
        ? 0
        : Math.min(INSTALL_APPLY_GRACE_MS, Math.max(0, startedAt + INSTALL_APPLY_GRACE_MS - now));
    // SCIENT-FORK: an install still inside its grace is not reported as not applied yet.
    if (pendingMs === 0) yield* reportInstall(record.value);
    return { version, pendingMs };
  });
  const flagNotAppliedInstall = (version: string) =>
    Ref.set(notAppliedVersionRef, Option.some(version)).pipe(
      Effect.andThen(
        logUpdaterWarning("the last update install did not apply", {
          version: environment.appVersion,
          targetVersion: version,
        }),
      ),
    );

  const baseUpdateState = (channel: DesktopUpdateChannel, disabledReason: Option.Option<string>) =>
    Ref.get(notAppliedVersionRef).pipe(
      Effect.map((notAppliedVersion) => ({
        ...createBaseUpdateState(channel, disabledReason, manualInstall, environment),
        // Callers fall back to the channel's reason only when nothing else turns updates off.
        ...(Option.isSome(disabledReason) &&
        disabledReason.value === Option.getOrUndefined(channelBlockedReason(channel))
          ? { channelBlockedByPolicy: true as const }
          : {}),
        ...Option.match(notAppliedVersion, {
          onNone: () => ({}),
          onSome: (version) => ({ notAppliedVersion: version }),
        }),
      })),
    );

  const resetInstallAction = Effect.all(
    [
      finishUpdateAction("install"),
      releaseQuitting, // SCIENT-FORK: a requested shutdown owns `quitting`.
      Ref.set(nativePreparingRef, false),
      updateSave.release,
      Ref.set(installRunningBackendsRef, []),
      removeUpdateRestartMarker,
      removeUpdateInProgressMarker,
      removeInstallRecord,
      restartTiming.cancel("install-cancelled"),
      withCoordinator((c) => c.cancelSession),
      updateState((state) =>
        state.status === "preparing"
          ? reduceDesktopUpdateStateOnInstallFailure(
              state,
              "Update preparation was interrupted. Retry the update.",
            )
          : state,
      ),
    ],
    { discard: true },
  );

  const recoverFailedInstall = Effect.fn("desktop.updates.recoverFailedInstall")(function* (
    message: string,
    retryDownload = false,
  ) {
    const ownsRecovery = yield* Ref.modify(activeUpdateActionRef, (activeAction) =>
      Option.isSome(activeAction) && activeAction.value === "install"
        ? ([true, Option.some<UpdateAction>("install-recovery")] as const)
        : ([false, activeAction] as const),
    );
    if (!ownsRecovery) return;

    yield* restartTiming.cancel("install-failed");
    yield* withCoordinator((c) => c.failSession(message));
    yield* Ref.set(nativePreparingRef, false);
    yield* releaseQuitting; // SCIENT-FORK: a requested shutdown owns `quitting`.
    yield* updateSave.release;
    yield* removeUpdateRestartMarker;
    yield* removeUpdateInProgressMarker;
    yield* removeInstallRecord;
    if (retryDownload) {
      yield* scheduleDownloadRetry((yield* Ref.get(updateStateRef)).availableVersion, 1);
    }
    yield* Effect.gen(function* () {
      const runningInstances = yield* Ref.getAndSet(installRunningBackendsRef, []);
      const instances = (yield* pool.list).filter((instance) =>
        runningInstances.includes(instance),
      );
      const restartExit = yield* Effect.forEach(instances, (instance) => instance.start, {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.exit);
      yield* updateState((current) =>
        retryDownload
          ? reduceDesktopUpdateStateOnDownloadFailure(
              { ...current, downloadedVersion: null },
              message,
            )
          : reduceDesktopUpdateStateOnInstallFailure(current, message),
      );
      if (Exit.isFailure(restartExit)) {
        yield* logUpdaterError("Desktop update install recovery could not restart every backend.");
      }
    }).pipe(
      Effect.catchCause(() =>
        logUpdaterError("Desktop update install recovery failed unexpectedly."),
      ),
      Effect.ensuring(finishUpdateAction("install-recovery")),
    );
  });

  let preparingInstall: { error: Option.Option<unknown> } | undefined;
  // SCIENT-FORK:START — options: startup recovery installs without the save barrier.
  const installDownloadedUpdate = (
    expectedVersion?: string,
    options?: DesktopPreparedUpdateInstallOptions,
    resumeNativeQuit = false,
  ) =>
    // SCIENT-FORK:END
    Effect.scoped(
      Effect.gen(function* () {
        const admission = yield* admitAfterCheck(
          Effect.gen(function* () {
            const state = yield* Ref.get(updateStateRef);
            const activeAction = yield* Ref.get(activeUpdateActionRef);
            const hasExpectedDownload =
              state.downloadedVersion !== null &&
              (expectedVersion === undefined || state.downloadedVersion === expectedVersion);
            if (
              (yield* Ref.get(desktopState.quitting)) ||
              !(yield* Ref.get(updaterConfiguredRef)) ||
              !state.enabled ||
              !hasExpectedDownload
            ) {
              return "refused" as const;
            }
            if (Option.isSome(activeAction)) {
              // SCIENT-FORK: never hold a normal Quit behind a network check.
              return activeAction.value === "check" && !options?.automatic
                ? ("wait-for-check" as const)
                : ("refused" as const);
            }
            // SCIENT-FORK: an automatic install never retries an error or a failed handoff.
            if (
              options?.automatic &&
              !resumeNativeQuit &&
              (state.status !== "downloaded" ||
                !(yield* desktopSettings.get).automaticUpdates ||
                Option.getOrNull(yield* Ref.get(previousHandoff)) === state.downloadedVersion ||
                state.notAppliedVersion === state.downloadedVersion)
            )
              return "refused" as const;
            const hasInstallableDownload =
              state.status === "downloaded" ||
              (state.status === "error" &&
                (state.errorContext === null || state.errorContext === "install"));
            if (!hasInstallableDownload) return "refused" as const;
            return (yield* tryStartUpdateAction("install"))
              ? ("admitted" as const)
              : ("refused" as const);
          }),
        );
        if (admission === "refused") {
          // Repeated clicks during an active install focus the independent progress surface.
          if ((yield* installerReserved) && !options?.automatic) {
            yield* withCoordinator((c) => c.revealProgressIfActive.pipe(Effect.asVoid));
          }
          return { accepted: false, completed: false, failed: false };
        }
        // SCIENT-FORK:START — a launch install records its attempt only once it holds the updater.
        // Holding the reservation: an interruption or defect here gives it back too.
        if (
          options?.admitted &&
          !(yield* options.admitted.pipe(Effect.onError(() => finishUpdateAction("install"))))
        ) {
          yield* finishUpdateAction("install");
          return { accepted: false, completed: false, failed: false };
        }
        // SCIENT-FORK:END

        yield* Ref.set(installRunningBackendsRef, []);
        // SCIENT-FORK:START — a launch install shares its Quit signal.
        const attempt = {
          stop: options?.stop ?? (yield* Deferred.make<void>()),
          done: yield* Deferred.make<void>(),
        };
        // SCIENT-FORK:END
        if (options?.automatic?.reason !== "quit") preparation = attempt;
        return yield* Effect.gen(function* () {
          const targetVersion = (yield* Ref.get(updateStateRef)).downloadedVersion;
          if (targetVersion === null) {
            return yield* Effect.die(new Error("The admitted update is no longer downloaded."));
          }
          const automatic = options?.automatic;
          // SCIENT-FORK:START — after either save a returning user or new job can veto.
          let workVeto = false;
          const stillSafe = Effect.gen(function* () {
            if (!automatic) return true;
            workVeto = !(yield* automatic.safe);
            return !workVeto && (resumeNativeQuit || (yield* desktopSettings.get).automaticUpdates);
          });
          const postpone = Effect.gen(function* () {
            if (electronUpdater.clearFastMacAuthorization) {
              yield* electronUpdater.clearFastMacAuthorization;
            }
            const preparedForQuit = (yield* electronUpdater.readyNativeVersion) === targetVersion;
            const pending = (yield* electronUpdater.authorizedNativeVersion) === targetVersion;
            yield* Ref.set(nativePreparingRef, false);
            yield* releaseQuitting;
            yield* updateSave.release;
            yield* restartTiming.cancel("install-cancelled");
            yield* withCoordinator((c) => c.cancelSession);
            yield* outcomes.installDeferred;
            yield* logUpdaterInfo("update postponed", {
              targetVersion,
              workVeto,
              pending,
              preparedForQuit,
            });
            yield* updateState((state) => ({
              ...state,
              status: "downloaded",
              message: preparedForQuit
                ? "This update is prepared and will install the next time you quit Scient, even if automatic updates are turned off."
                : pending
                  ? "An update was requested. macOS may install it when you quit Scient."
                  : null,
            }));
            yield* finishUpdateAction("install");
            return {
              accepted: false,
              completed: false,
              failed: false,
              ...(workVeto ? { quitFallback: "confirm" as const } : {}),
            };
          });
          // SCIENT-FORK:END
          const quitting = automatic?.reason === "quit";
          // SCIENT-FORK:START — recheck automatic safety right after acquiring admission and BEFORE
          // recording an install attempt, creating a session, or interrupting active work.
          if (automatic && !(yield* stillSafe)) {
            yield* finishUpdateAction("install");
            return {
              accepted: false,
              completed: false,
              failed: false,
              ...(workVeto ? { quitFallback: "confirm" as const } : {}),
            };
          }
          const admissionWallMs = yield* Clock.currentTimeMillis;
          const admissionMonoMs = performance.now();
          const clickAnchorWallMs =
            options?.clickedAtMs !== undefined &&
            Number.isFinite(options.clickedAtMs) &&
            options.clickedAtMs <= admissionWallMs &&
            admissionWallMs - options.clickedAtMs <= 30_000
              ? options.clickedAtMs
              : admissionWallMs;
          const preparedForRestart =
            Option.getOrNull(yield* Ref.get(preparedVersionRef)) === targetVersion;
          // SCIENT-FORK: the attempt starts at consent, so a failed native preparation counts.
          const installAttemptRef = yield* outcomes.installStarted(
            targetVersion,
            automatic?.reason ?? "click",
          );
          // SCIENT-FORK:START — show independent visible progress immediately (<100ms) on explicit
          // restarts; keep silent on ordinary Quit and quiet background installs until reopened.
          const preserveQuietRelaunch = automatic?.preserveQuietRelaunch === true;
          const wantVisibleProgress = !quitting && !preserveQuietRelaunch;
          const attemptTimestamp = yield* Clock.currentTimeMillis;
          const attemptId = installAttemptRef ?? `${targetVersion}-${attemptTimestamp}`;
          let ackConfirmedVisible = false;
          yield* withCoordinator((c) =>
            c
              .beginSession({
                attemptId,
                targetVersion,
                installMode: automatic?.reason ?? "click",
                reopenAfterInstall: !quitting,
                visibleProgress: wantVisibleProgress,
                preserveQuietRelaunch,
                ...(automatic?.quietWindowMode !== undefined
                  ? { quietWindowMode: automatic.quietWindowMode }
                  : {}),
              })
              .pipe(
                Effect.andThen(c.ackConfirmedVisible ?? Effect.succeed(false)),
                Effect.tap((confirmed) =>
                  Effect.sync(() => {
                    ackConfirmedVisible = confirmed;
                  }),
                ),
                Effect.asVoid,
              ),
          );
          const ackFinishedWallMs = yield* Clock.currentTimeMillis;
          const clickToAckMs =
            wantVisibleProgress && ackConfirmedVisible
              ? Math.max(
                  0,
                  Math.round(
                    options?.clickedAtMs !== undefined
                      ? ackFinishedWallMs - clickAnchorWallMs
                      : performance.now() - admissionMonoMs,
                  ),
                )
              : undefined;
          yield* restartTiming.begin(targetVersion, {
            attemptId,
            preparedForRestart,
            clickedAtMs: clickAnchorWallMs,
            ...(clickToAckMs !== undefined ? { clickToAckMs } : {}),
          });
          // SCIENT-FORK:END
          yield* updateState((state) => ({
            ...state,
            status: "preparing",
            message: "Preparing update… You can keep working.",
            errorContext: null,
            canRetry: false,
          }));
          yield* Ref.set(nativePreparingRef, true);
          // SCIENT-FORK: a window that never loaded the app cannot answer, and has nothing to save.
          if (!(yield* noAppLoaded(options)) && !(yield* updateSave.prepare)) {
            yield* Ref.set(nativePreparingRef, false);
            yield* outcomes.installDeferred;
            yield* recoverFailedInstall(
              quitting
                ? "Scient could not confirm that every workspace was saved."
                : "Scient could not save every open workspace. Save your changes and retry the update.",
            );
            return {
              accepted: true,
              completed: false,
              failed: true,
              quitFallback: "unsaved" as const,
            };
          }
          // SCIENT-FORK: avoid arming a native install after an automatic veto.
          if ((yield* Deferred.isDone(attempt.stop)) || !(yield* stillSafe)) return yield* postpone;
          yield* withCoordinator((c) => c.updateStage("preparing"));
          // SCIENT-FORK:START — time out only our wait. Electron can still finish in the background.
          let checkNativeReadiness = resumeNativeQuit;
          let nativeFailed = false;
          if (!resumeNativeQuit) {
            const prepare = electronUpdater.prepareUpdate(targetVersion);
            if (quitting) {
              checkNativeReadiness = Option.isNone(
                yield* prepare.pipe(
                  Effect.timeoutOption(QUIT_PREPARE_TIMEOUT),
                  Effect.tap((result) =>
                    Option.isNone(result)
                      ? logUpdaterInfo("Quit reached the native preparation deadline", {
                          targetVersion,
                        })
                      : Effect.void,
                  ),
                  Effect.catchTags({
                    ElectronUpdaterPrepareUpdateError: (error) => {
                      nativeFailed = true;
                      return outcomes.installFailed(error.cause).pipe(
                        Effect.andThen(
                          logUpdaterWarning(error.message, {
                            cause: describeUpdateErrorCause(error.cause),
                          }),
                        ),
                        Effect.as(Option.none()),
                      );
                    },
                  }),
                ),
              );
            } else {
              // The ready record survives an unconfirmed Quit. Give its one launch attempt
              // time to finish, but let a file or link open without waiting for Squirrel.
              const atLaunch = automatic?.reason === "launch";
              const macLaunch = atLaunch && environment.platform === "darwin";
              const launchTimeout = macLaunch ? MAC_LAUNCH_PREPARE_TIMEOUT : LAUNCH_PREPARE_TIMEOUT;
              const stop = Deferred.await(attempt.stop);
              const stopWaiting = macLaunch
                ? Effect.raceFirst(
                    stop,
                    automatic.safe.pipe(
                      Effect.repeat({
                        while: (safe) => safe,
                        schedule: Schedule.spaced(LAUNCH_READY_POLL),
                      }),
                    ),
                  )
                : stop;
              const result = yield* Effect.raceFirst(
                prepare.pipe(Effect.timeoutOption(atLaunch ? launchTimeout : "5 minutes")),
                stopWaiting.pipe(Effect.as(Option.none())),
              );
              if (Option.isNone(result)) {
                if (yield* Deferred.isDone(attempt.stop)) {
                  yield* logUpdaterInfo("Quit took over update preparation", {
                    targetVersion,
                    trigger: automatic?.reason ?? "manual",
                  });
                  return yield* postpone;
                }
                if (automatic) return yield* postpone;
                return yield* new ElectronUpdater.ElectronUpdaterPrepareUpdateError({
                  channel: null,
                  cause: new Error(
                    "Native preparation timed out. Retry to await the same authorized update.",
                  ),
                });
              }
            }
          }
          if (yield* Deferred.isDone(attempt.stop)) return yield* postpone;
          if (automatic?.reason !== "idle" && preparation === attempt) preparation = undefined;
          // SCIENT-FORK:END
          yield* updateState((state) => ({
            ...state,
            message: quitting
              ? "Saving your work before quitting…"
              : "Saving your work before restarting…",
          }));
          yield* withCoordinator((c) => c.updateStage("saving"));
          yield* Ref.set(desktopState.quitting, true);
          // SCIENT-FORK: see the save barrier above.
          if (!(yield* noAppLoaded(options)) && !(yield* updateSave.prepareForRestart)) {
            yield* Ref.set(nativePreparingRef, false);
            yield* outcomes.installDeferred;
            yield* recoverFailedInstall(
              quitting
                ? "Scient could not confirm that every workspace was saved."
                : "A workspace could not be saved. Save your changes and retry the update." +
                    (environment.platform === "darwin"
                      ? " This update is already authorized; quitting Scient can install it."
                      : ""),
            );
            return {
              accepted: true,
              completed: false,
              failed: true,
              quitFallback: "unsaved" as const,
            };
          }
          // SCIENT-FORK: repeat after native preparation and the final save.
          if (!(yield* stillSafe) || (yield* Deferred.isDone(attempt.stop))) return yield* postpone;
          if (preparation === attempt) preparation = undefined;
          yield* Ref.set(nativePreparingRef, false);
          // SCIENT-FORK:START — a normal exit applies a ready Squirrel update without relaunch.
          // Sample readiness after the final save. A pending operation may have finished during it.
          if (
            checkNativeReadiness &&
            (yield* electronUpdater.readyNativeVersion) !== targetVersion
          ) {
            yield* logUpdaterInfo("Quit without a confirmed native handoff", {
              targetVersion,
              resumeNativeQuit,
            });
            yield* outcomes.installDeferred;
            yield* restartTiming.cancel(nativeFailed ? "install-failed" : "native-unconfirmed");
            yield* finishUpdateAction("install");
            // Keep windows locked until ordinary shutdown. Never record an unconfirmed install.
            return { accepted: true, completed: false, failed: false };
          }
          // SCIENT-FORK:END
          yield* logUpdaterInfo("update preparation ready", {
            version: targetVersion,
            nativePreparation: environment.platform === "darwin",
            resumeNativeQuit,
          });
          if (!quitting) yield* writeUpdateRestartMarker;
          yield* writeUpdateInProgressMarker;
          const state = yield* Ref.get(updateStateRef);
          if (state.downloadedVersion !== null) {
            // SCIENT-FORK: clear the progress message without reopening the reserved installer.
            yield* setState({ ...state, message: null, errorContext: null });
            yield* writeInstallRecord(
              state.downloadedVersion,
              installAttemptRef,
              automatic?.reason ?? "click",
            );
          }
          // Stop pooled backends and SSH tunnels before quitAndInstall can outrun their scope finalizers.
          const instances = yield* pool.list;
          // stop clears desiredRunning, so retain the recovery set beforehand.
          const runningInstances = yield* Effect.filter(instances, (instance) =>
            instance.snapshot.pipe(Effect.map((snapshot) => snapshot.desiredRunning)),
          );
          yield* Ref.set(installRunningBackendsRef, runningInstances);
          yield* restartTiming.shutdownStarted;
          yield* withCoordinator((c) => c.updateStage("stopping"));
          // Finish stopping the backends even when native staging fails. Recovery restarts them.
          // SCIENT-FORK: not `preparation`, which already names this install attempt.
          const staging = { error: Option.none<unknown>() };
          preparingInstall = staging;
          const [prepared] = yield* Effect.all(
            [
              Effect.exit(electronUpdater.prepareInstall),
              Effect.forEach(
                instances,
                (instance) =>
                  instance.stop({ timeout: DesktopBackendManager.BACKEND_QUIT_STOP_TIMEOUT }),
                { concurrency: "unbounded" },
              ),
              sshEnvironment.closeAllTunnels,
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                preparingInstall = undefined;
              }),
            ),
          );
          yield* prepared;
          if (Option.isSome(staging.error)) {
            yield* handleUpdaterError(staging.error.value);
            return { accepted: true, completed: false, failed: true };
          }
          if (environment.platform === "darwin") yield* keepMacAppName;
          yield* restartTiming.nativeHandoff;
          yield* withCoordinator((c) => c.updateStage("installing"));
          // SCIENT-FORK: the installer may end this process before anything else is recorded.
          yield* outcomes.installHandoff;
          yield* Ref.set(handingOffRef, true);
          // SCIENT-FORK:START — a Quit that arrived past the last stop point still leaves the app
          // closed: the update installs as at any Quit, without reopening Scient. Decided with
          // nothing left to await before the installer starts.
          const quitTookOver = automatic?.reason === "launch" && (yield* shutdownRequested);
          const liveSession = Option.isSome(coordinator)
            ? readUpdateInstallSessionSync(coordinator.value.sessionPath)
            : null;
          const explicitReopenRequested = liveSession?.explicitReopenRequested === true;
          if (quitTookOver && !explicitReopenRequested) {
            yield* removeUpdateRestartMarker;
            yield* withCoordinator((c) =>
              c.updateStage("installing", { reopenAfterInstall: false, visibleProgress: false }),
            );
            yield* logUpdaterInfo("Quit took over the launch update install", { targetVersion });
          }
          // SCIENT-FORK:END
          const effectiveForceRunAfter =
            (automatic?.reason !== "quit" && !quitTookOver) || explicitReopenRequested;
          yield* electronUpdater
            .quitAndInstall({
              expectedVersion: targetVersion,
              isSilent: true,
              // SCIENT-FORK: ordinary Quit leaves the app closed unless the user explicitly reopened it.
              isForceRunAfter: effectiveForceRunAfter,
            })
            .pipe(Effect.ensuring(Ref.set(handingOffRef, false)));
          return { accepted: true, completed: false, failed: false };
        }).pipe(
          Effect.catchTags({
            ElectronUpdaterPrepareUpdateError: Effect.fn(
              "desktop.updates.handlePreparationFailure",
            )(function* (error) {
              // SCIENT-FORK: one outcome per install; a paused save is not an update failure.
              yield* outcomes.installFailed(error.cause);
              yield* recoverFailedInstall(error.message, error.retryDownload ?? false);
              yield* logUpdaterWarning(error.message, {
                errorTag: error._tag,
                cause: describeUpdateErrorCause(error.cause),
              });
              return { accepted: true, completed: false, failed: true };
            }),
            ElectronUpdaterQuitAndInstallError: Effect.fn("desktop.updates.handleInstallFailure")(
              function* (error) {
                // SCIENT-FORK: one outcome per install, however many paths report its failure.
                yield* outcomes.installFailed(error.cause);
                const cause = describeUpdateErrorCause(error.cause);
                yield* recoverFailedInstall(`${error.message} ${cause}`);
                yield* logUpdaterError(error.message, {
                  errorTag: error._tag,
                  cause,
                  channel: error.channel,
                  isSilent: error.isSilent,
                  isForceRunAfter: error.isForceRunAfter,
                });
                return { accepted: true, completed: false, failed: true };
              },
            ),
          }),
          Effect.onInterrupt(() => resetInstallAction),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (Cause.hasInterruptsOnly(cause)) {
                return yield* Effect.failCause(cause);
              }
              const error = new DesktopUpdateUnexpectedActionError({ action: "install", cause });
              // SCIENT-FORK: one outcome per install, however many paths report its failure.
              yield* outcomes.installFailed(error);
              yield* recoverFailedInstall(error.message);
              yield* logUpdaterError(error.message, {
                errorTag: error._tag,
                cause: describeUpdateErrorCause(error.cause),
                action: error.action,
              });
              return { accepted: true, completed: false, failed: true };
            }),
          ),
          Effect.ensuring(
            Effect.gen(function* () {
              if (preparation === attempt) preparation = undefined;
              yield* Deferred.succeed(attempt.done, undefined);
            }),
          ),
        );
      }),
    ).pipe(Effect.withSpan("desktop.updates.installDownloadedUpdate"));

  const downloadedFileMissing = Ref.get(downloadedFileRef).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(false),
        onSome: (path) =>
          fileSystem.exists(path).pipe(
            Effect.map((exists) => !exists),
            Effect.orElseSucceed(() => false),
          ),
      }),
    ),
  );

  const installWithExpectedVersion = Effect.fn("desktop.updates.install")(function* (
    expectedVersion?: string,
    // SCIENT-FORK: passed through to installDownloadedUpdate.
    options?: DesktopPreparedUpdateInstallOptions,
  ) {
    if (yield* Ref.get(desktopState.quitting)) {
      return {
        accepted: false,
        completed: false,
        failed: false,
        state: yield* Ref.get(updateStateRef),
      };
    }
    const retained = yield* Ref.get(updateStateRef);
    const retainedVersion = retained.downloadedVersion;
    const retainsExpectedDownload =
      retainedVersion !== null &&
      (expectedVersion === undefined || retainedVersion === expectedVersion);
    // A cache cleaner can delete the archive; Squirrel.Mac would then fail every install attempt.
    if (retainsExpectedDownload && (yield* downloadedFileMissing)) {
      // SCIENT-FORK: never make Quit wait for a replacement download.
      if (options?.automatic)
        return { accepted: false, completed: false, failed: false, state: retained };
      const admission = yield* Effect.scoped(
        admitAfterCheck(
          Effect.gen(function* () {
            const current = yield* Ref.get(updateStateRef);
            if (current.downloadedVersion !== retainedVersion) {
              return "refused" as const;
            }
            const activeAction = yield* Ref.get(activeUpdateActionRef);
            if (Option.isSome(activeAction)) {
              return activeAction.value === "check"
                ? ("wait-for-check" as const)
                : ("refused" as const);
            }
            const nextState = reduceDesktopUpdateStateOnDownloadLost(current);
            yield* setStateLocked(nextState);
            return "admitted" as const;
          }),
        ),
      );
      if (admission === "refused") {
        return {
          accepted: false,
          completed: false,
          failed: false,
          state: yield* Ref.get(updateStateRef),
        };
      }
      yield* emitState;
      yield* logUpdaterWarning("the downloaded update file is gone; downloading it again", {
        version: retainedVersion,
      });
      const download = yield* downloadAvailableUpdate("explicit", retainedVersion);
      if (!download.completed) {
        return {
          accepted: download.accepted,
          completed: false,
          failed: download.accepted,
          state: yield* Ref.get(updateStateRef),
        };
      }
    }
    const result = yield* installDownloadedUpdate(
      expectedVersion ?? retainedVersion ?? undefined,
      options,
    );
    return {
      accepted: result.accepted,
      completed: result.completed,
      failed: result.failed,
      ...("quitFallback" in result ? { quitFallback: result.quitFallback } : {}),
      state: yield* Ref.get(updateStateRef),
    };
  });

  // A check can fire before the network is back, as right after a wake. It gets one retry.
  const pollForUpdates = Effect.fn("desktop.updates.pollForUpdates")(function* (
    poller: DesktopUpdatePollerError["poller"],
  ) {
    if (!(yield* checkForUpdates(poller))) return;
    if (yield* Ref.get(lastCheckFailedRef)) {
      yield* Effect.sleep(AUTO_UPDATE_RETRY_DELAY);
      if (!(yield* Ref.get(lastCheckFailedRef))) return;
      if (!(yield* checkForUpdates(`${poller}-retry`)) || (yield* Ref.get(lastCheckFailedRef)))
        return;
    }
  });

  // SCIENT-FORK:START — logs one poll's failure; the poller keeps its schedule.
  const logPollerFailure = (
    poller: DesktopUpdatePollerError["poller"],
    cause: Cause.Cause<unknown>,
  ) => {
    const error = new DesktopUpdatePollerError({ poller, cause });
    return logUpdaterError(error.message, {
      errorTag: error._tag,
      cause: describeUpdateErrorCause(error.cause),
      poller: error.poller,
    });
  };
  // SCIENT-FORK:END

  const forkPoller = (
    poller: DesktopUpdatePollerError["poller"],
    schedule: (poll: Effect.Effect<void>) => Effect.Effect<unknown>,
  ) =>
    schedule(
      pollForUpdates(poller).pipe(
        // SCIENT-FORK:START — an unexpected failure ends one poll, not polling.
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => logPollerFailure(poller, cause),
        ),
        // SCIENT-FORK:END
      ),
    ).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        const error = new DesktopUpdatePollerError({ poller, cause });
        return logUpdaterError(error.message, {
          errorTag: error._tag,
          cause: describeUpdateErrorCause(error.cause),
          poller: error.poller,
        });
      }),
      Effect.forkScoped,
    );

  const startUpdatePollers: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
    yield* forkPoller("startup", (poll) =>
      Effect.sleep(AUTO_UPDATE_STARTUP_DELAY).pipe(Effect.andThen(poll)),
    );
    yield* forkPoller("poll", (poll) =>
      Effect.sleep(AUTO_UPDATE_POLL_INTERVAL).pipe(Effect.andThen(poll), Effect.forever),
    );
    // A machine that slept through releases checks when it wakes, not at the next interval.
    const resumes = yield* Queue.sliding<void>(1);
    yield* powerMonitor.onSimpleEvent("resume", () => {
      Queue.offerUnsafe(resumes, undefined);
    });
    yield* forkPoller("resume", (poll) =>
      Queue.take(resumes).pipe(
        // SCIENT-FORK:START — wake may not focus a window. Replay only the local snapshot;
        // even a failure to enumerate windows must leave the scheduled network check intact.
        Effect.andThen(
          emitState.pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              () => logUpdaterWarning("Unable to refresh update status on resume"),
            ),
          ),
        ),
        // SCIENT-FORK:END
        Effect.andThen(Effect.sleep(AUTO_UPDATE_STARTUP_DELAY)),
        Effect.andThen(poll),
        Effect.forever,
      ),
    );
  }).pipe(Effect.withSpan("desktop.updates.startPollers"));

  const handleUpdateAvailable = Effect.fn("desktop.updates.handleUpdateAvailable")(function* (
    raw: unknown,
  ) {
    // SCIENT-FORK: track the provider and package sizes of the cached offer.
    yield* Ref.set(offeredSourceRef, yield* Ref.get(updateSourceKindRef));
    yield* outcomes.updateOffered(raw);
    yield* decodeUpdateInfo(raw).pipe(
      Effect.flatMap(
        Effect.fn("desktop.updates.applyUpdateAvailable")(function* (info) {
          if (yield* installerReserved) return;
          const authorizedVersion = yield* electronUpdater.authorizedNativeVersion;
          if (authorizedVersion !== null && authorizedVersion !== info.version) return;
          const state = yield* Ref.get(updateStateRef);
          if (!(yield* offerable(info.version, state))) {
            yield* logUpdaterInfo("ignoring update outside the selected channel or its floor", {
              version: info.version,
              channel: state.channel,
            });
            const checkedAt = yield* currentIsoTimestamp;
            yield* setState(yield* noOfferState(state, checkedAt));
            yield* Ref.set(lastLoggedDownloadMilestoneRef, -1);
            return;
          }
          if (isOffered(state) && state.availableVersion === info.version) return;
          // A lagging mirror can offer a build newer than the app but older than its download.
          if (
            state.downloadedVersion !== null &&
            compareSemverVersions(info.version, state.downloadedVersion) < 0
          ) {
            yield* setState(yield* noOfferState(state, yield* currentIsoTimestamp));
            return;
          }

          const checkedAt = yield* currentIsoTimestamp;
          if (manualInstall) {
            yield* setState({
              ...reduceDesktopUpdateStateOnUpdateAvailable(state, info.version, checkedAt),
              status: "manual",
            });
            return;
          }
          const { releaseNotes, omittedReleaseCount } = normalizeDesktopUpdateReleaseNotes(
            // A mirror's notes come from the offered version's own manifest, not a GitHub feed entry.
            policy.feedUrl !== undefined ? info.releaseNotes : releaseNotesOfOfferedVersion(info),
            info.version,
            state.channel,
            releaseDateText(info.releaseDate),
          );
          yield* setState(
            reduceDesktopUpdateStateOnUpdateAvailable(
              state,
              info.version,
              checkedAt,
              releaseNotes,
              omittedReleaseCount,
            ),
          );
          yield* Ref.set(lastLoggedDownloadMilestoneRef, -1);
          yield* logUpdaterInfo("update available", {
            version: info.version,
            releaseNoteGroups: releaseNotes.length,
            omittedReleaseCount,
          });
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        const error = new DesktopUpdateEventHandlingError({ event: "update-available", cause });
        return logUpdaterWarning(error.message, {
          errorTag: error._tag,
          cause: describeUpdateErrorCause(error.cause),
          event: error.event,
        }).pipe(
          // SCIENT-FORK:START — an offer the app cannot read ends the check that found it, so the
          // control never stays at "Checking for updates…"; the check records it as a feed failure.
          Effect.andThen(
            Effect.gen(function* () {
              // The check that found it failed, even when a re-check keeps an earlier offer shown.
              yield* outcomes.checkFailed(
                new DesktopUpdateUnreadableResultError({ code: "ERR_UPDATER_INVALID_UPDATE_INFO" }),
              );
              if ((yield* Ref.get(updateStateRef)).status !== "checking") return;
              const failedAt = yield* currentIsoTimestamp;
              yield* updateState((current) =>
                current.status === "checking"
                  ? reduceDesktopUpdateStateOnCheckFailure(
                      current,
                      "Scient could not read the update information. Try again later.",
                      failedAt,
                    )
                  : current,
              );
            }),
          ),
          // SCIENT-FORK:END
        );
      }),
    );
  });

  const handleUpdateNotAvailable = Effect.gen(function* () {
    if (yield* installerReserved) return;
    const checkedAt = yield* currentIsoTimestamp;
    const state = yield* Ref.get(updateStateRef);
    yield* setState(yield* noOfferState(state, checkedAt));
    yield* Ref.set(lastLoggedDownloadMilestoneRef, -1);
    yield* logUpdaterInfo("no updates available");
  }).pipe(Effect.withSpan("desktop.updates.handleUpdateNotAvailable"));

  const handleUpdaterError = Effect.fn("desktop.updates.handleUpdaterError")(function* (
    cause: unknown,
  ) {
    const activeAction = yield* activeUpdateAction;
    const state = yield* Ref.get(updateStateRef);
    if (state.channel === "beta" && isEmptyBetaFeedError(cause)) {
      return;
    }
    const error = new DesktopUpdaterReportedError({
      operation: Option.match(activeAction, {
        onNone: () => "background" as const,
        onSome: (action) => (action === "install-recovery" ? "install" : action),
      }),
      cause,
    });
    // The awaited preparation owns its error and recovery; a duplicate native event cannot release its lease.
    if ((yield* Ref.get(nativePreparingRef)) || (yield* Ref.get(handingOffRef))) return;
    if (Option.isSome(activeAction) && activeAction.value === "install") {
      // SCIENT-FORK: installers report failure here; one outcome per install.
      yield* outcomes.installFailed(cause);
      const reason = describeUpdateErrorCause(error.cause);
      yield* recoverFailedInstall(`${error.message} ${reason}`);
      yield* logUpdaterError(error.message, {
        errorTag: error._tag,
        cause: reason,
        operation: error.operation,
      });
      return;
    }

    if (Option.isNone(activeAction)) {
      const checkedAt = yield* currentIsoTimestamp;
      yield* updateState(({ trackMismatch: _trackMismatch, ...current }) => ({
        ...current,
        status: "error",
        message: error.message,
        checkedAt,
        downloadPercent: null,
        errorContext: current.errorContext,
        canRetry: getCanRetryFromState(current),
      }));
    }

    yield* logUpdaterError(error.message, {
      errorTag: error._tag,
      cause: describeUpdateErrorCause(error.cause),
      operation: error.operation,
    });
  });

  const handleDownloadProgress = Effect.fn("desktop.updates.handleDownloadProgress")(function* (
    raw: unknown,
  ) {
    // SCIENT-FORK: what the download transferred, for its outcome.
    yield* outcomes.downloadProgress(raw);
    yield* decodeDownloadProgressInfo(raw).pipe(
      Effect.flatMap(
        Effect.fn("desktop.updates.applyDownloadProgress")(function* (progress) {
          const percent = Math.floor(progress.percent);
          const outcome = yield* stateMutex.withPermits(1)(
            Effect.gen(function* () {
              const state = yield* Ref.get(updateStateRef);
              // SCIENT-FORK:START — an install also reserves the updater during handoff.
              if (state.status !== "downloading" || (yield* installerReserved)) {
                return "ignored" as const;
              }
              // SCIENT-FORK:END
              if (
                !shouldBroadcastDownloadProgress(state.downloadPercent, progress.percent) &&
                state.message === null
              ) {
                return "unchanged" as const;
              }
              const nextState = reduceDesktopUpdateStateOnDownloadProgress(state, progress.percent);
              yield* setStateLocked(nextState);
              return "updated" as const;
            }),
          );
          if (outcome === "ignored") {
            return;
          }
          if (outcome === "updated") {
            yield* emitState;
          }
          const milestone = percent - (percent % 10);
          const lastLoggedMilestone = yield* Ref.get(lastLoggedDownloadMilestoneRef);
          if (milestone > lastLoggedMilestone) {
            yield* Ref.set(lastLoggedDownloadMilestoneRef, milestone);
            yield* logUpdaterInfo("download progress", { percent });
          }
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        const error = new DesktopUpdateEventHandlingError({ event: "download-progress", cause });
        return logUpdaterWarning(error.message, {
          errorTag: error._tag,
          cause: describeUpdateErrorCause(error.cause),
          event: error.event,
        });
      }),
    );
  });

  const handleUpdateDownloaded = Effect.fn("desktop.updates.handleUpdateDownloaded")(function* (
    raw: unknown,
  ) {
    yield* decodeUpdateInfo(raw).pipe(
      Effect.flatMap(
        Effect.fn("desktop.updates.applyUpdateDownloaded")(function* (info) {
          if (yield* installerReserved) return;
          const state = yield* Ref.get(updateStateRef);
          if (state.availableVersion !== null && state.availableVersion !== info.version) {
            yield* logUpdaterInfo("ignoring superseded update download", {
              version: info.version,
              availableVersion: state.availableVersion,
            });
            // A newer offer's download joined this finished one; offer it again rather than wait.
            if (state.status === "downloading") {
              yield* setState({ ...state, status: "available", downloadPercent: null });
            }
            return;
          }
          // A download can finish after its track switch moved on; never offer that build.
          if (!(yield* offerable(info.version, state))) {
            yield* logUpdaterInfo("ignoring download outside the selected channel or its floor", {
              version: info.version,
              channel: state.channel,
            });
            // Staying "downloading" would block every check.
            if (state.status === "downloading") {
              yield* setState(
                reduceDesktopUpdateStateOnNoUpdate(state, yield* currentIsoTimestamp),
              );
            }
            return;
          }
          yield* Ref.set(downloadedFileRef, Option.fromNullishOr(info.downloadedFile));
          // SCIENT-FORK: before the state, so a summary of "downloaded" reads its first time.
          yield* rememberReady(info.version, info.downloadedFile);
          yield* Ref.set(downloadedSourceRef, yield* downloadSource);
          yield* setState(reduceDesktopUpdateStateOnDownloadComplete(state, info.version));
          yield* logUpdaterInfo("update downloaded", { version: info.version });
          // SCIENT-FORK: written after the state; electron-updater does not wait for this handler.
          yield* saveReadyRecord;
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        const error = new DesktopUpdateEventHandlingError({ event: "update-downloaded", cause });
        return Effect.gen(function* () {
          const recovered = yield* stateMutex.withPermits(1)(
            Effect.gen(function* () {
              const state = yield* Ref.get(updateStateRef);
              if (state.status !== "downloading") return false;
              yield* setStateLocked(
                reduceDesktopUpdateStateOnDownloadFailure(state, error.message),
              );
              return true;
            }),
          );
          if (recovered) yield* emitState;
          yield* logUpdaterWarning(error.message, {
            errorTag: error._tag,
            cause: describeUpdateErrorCause(error.cause),
            event: error.event,
          });
        });
      }),
    );
  });

  // SCIENT-FORK:START — an update an earlier run downloaded installs at the next launch, before
  // the backend starts: nothing runs then and no window holds work. Each wait is bounded, and any
  // doubt leaves the update to Quit, inactivity or a click, as before.
  const installReadyUpdateAtLaunch = Effect.fn("desktop.updates.installReadyUpdateAtLaunch")(
    function* (launch: LaunchInstallInputs) {
      shutdownRequested = launch.shutdown.isRequested;
      const ready = yield* Ref.get(readyRecordRef);
      if (Option.isNone(ready) || manualInstall || !(yield* Ref.get(updaterConfiguredRef))) {
        return "none" as const;
      }
      const version = ready.value.version;
      const initial = yield* Ref.get(updateStateRef);
      if (!initial.enabled || initial.channelBlockedByPolicy) return "none" as const;
      const scope = yield* Ref.get(autoDownloadScopeRef);
      if (Option.isNone(scope)) return "none" as const;
      // Startup never waits on the facts journal; the fact is written when the journal can.
      const skip = (reason: DesktopUpdateOutcomes.InstallSkipReason) =>
        outcomes
          .installSkipped("launch", reason, version)
          .pipe(
            Effect.forkIn(scope.value),
            Effect.andThen(logUpdaterInfo("update not installed at launch", { version, reason })),
            Effect.as("skipped" as const),
          );
      if (!(yield* desktopSettings.get).automaticUpdates) return yield* skip("automatic-off");
      // A launch install that began once, whatever became of it, is not repeated at launch.
      if (ready.value.launchAttempted === true) return yield* skip("launch-tried");
      // An install of this version that did not apply is never retried by itself.
      if (
        Option.getOrNull(yield* Ref.get(previousHandoff)) === version ||
        initial.notAppliedVersion === version
      ) {
        return yield* skip("not-installable");
      }
      const archive = ready.value.downloadedFile;
      if (
        archive !== undefined &&
        !(yield* fileSystem.exists(archive).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* skip("not-installable");
      }
      // A file or link opened this run waits in memory for the app; the restart would lose it.
      const opened = "pending-open" as const;
      if (yield* launch.activationPending) return yield* skip(opened);

      // The lifecycle owns shutdown; its request (a Quit or a signal) is the only thing that stops
      // this install. It ends each wait and native preparation, and later makes the installer
      // leave Scient closed, so Scient stays closed only while that shutdown is under way.
      const stop = yield* Deferred.make<void>();
      yield* launch.shutdown.awaitRequest.pipe(
        Effect.andThen(Deferred.succeed(stop, undefined)),
        Effect.forkScoped,
      );
      const untilStop = <A>(effect: Effect.Effect<Option.Option<A>>) =>
        Effect.raceFirst(effect, Deferred.await(stop).pipe(Effect.as(Option.none<A>())));
      const stopped = logUpdaterInfo("Shutdown stopped the launch update install", {
        version,
      }).pipe(Effect.as("skipped" as const));
      let recorded = true;

      if (yield* Deferred.isDone(stop)) return yield* stopped;
      yield* launch.onAttempt;
      // electron-updater installs only what a check in this run found and a download validated.
      // The check keeps its reservation and records its own outcome however long it takes.
      const check = yield* checkForUpdates("launch-install").pipe(Effect.forkIn(scope.value));
      const checked = yield* untilStop(
        Fiber.await(check).pipe(Effect.timeoutOption(LAUNCH_CHECK_TIMEOUT)),
      );
      if (yield* Deferred.isDone(stop)) return yield* stopped;
      const exit = Option.getOrUndefined(checked);
      if (exit === undefined || !Exit.isSuccess(exit) || (yield* Ref.get(lastCheckFailedRef))) {
        return yield* skip("check-failed");
      }
      if (!exit.value) return yield* skip("update-busy");
      // The background download takes the offer; a cached archive is only verified again.
      const awaitReady = Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;
        const macCache = environment.platform === "darwin" && archive !== undefined;
        while (true) {
          if (yield* launch.activationPending) return Option.some(opened);
          const state = yield* Ref.get(updateStateRef);
          const downloaded = state.status === "downloaded" && state.downloadedVersion === version;
          // The download's reservation ends just after its archive is announced.
          if (downloaded && Option.isNone(yield* activeUpdateAction)) {
            return Option.some("ready" as const);
          }
          const offered = state.availableVersion;
          if (offered !== null && compareSemverVersions(offered, version) > 0) {
            return Option.some("newer-offer" as const);
          }
          const timeout =
            macCache && (downloaded || (state.downloadPercent ?? 0) === 0)
              ? MAC_CACHED_READY_TIMEOUT
              : LAUNCH_READY_TIMEOUT;
          if (
            (!downloaded &&
              (offered !== version ||
                (state.status !== "available" && state.status !== "downloading"))) ||
            (yield* Clock.currentTimeMillis) - startedAt >= Duration.toMillis(timeout)
          ) {
            return Option.some("not-ready" as const);
          }
          yield* Effect.sleep(LAUNCH_READY_POLL);
        }
      });
      const readiness = yield* untilStop(awaitReady);
      if (Option.isNone(readiness)) return yield* stopped;
      if (readiness.value !== "ready") return yield* skip(readiness.value);
      if (yield* Deferred.isDone(stop)) return yield* stopped;
      if (yield* launch.activationPending) return yield* skip(opened);
      // Saved once the install holds the updater, so a launch the install brings down or stalls is
      // not repeated, and one the updater turned away is not counted. A file or link that arrives
      // meanwhile postpones it at the save barriers, the last one just before the handoff.
      const result = yield* installWithExpectedVersion(version, {
        noAppLoaded: Effect.succeed(true),
        automatic: {
          reason: "launch",
          safe: launch.activationPending.pipe(Effect.map((pending) => !pending)),
        },
        stop,
        admitted: markLaunchAttempted(version).pipe(
          Effect.tap((saved) =>
            Effect.sync(() => {
              recorded = saved;
            }),
          ),
        ),
      });
      if (result.failed) return "failed" as const;
      if (!result.accepted) {
        if (yield* Deferred.isDone(stop)) return yield* stopped;
        if (yield* launch.activationPending) return yield* skip(opened);
        if (!recorded) return yield* skip("not-installable");
        // Another check or download took the updater; the update waits for its next chance.
        return yield* skip(Option.isSome(yield* activeUpdateAction) ? "update-busy" : "not-ready");
      }
      return "handed-off" as const;
    },
    (effect) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            logUpdaterError("The launch update install stopped unexpectedly.", {
              cause: describeUpdateErrorCause(cause),
            }).pipe(Effect.as("failed" as const)),
        ),
        Effect.scoped,
      ),
  );
  // SCIENT-FORK:END

  const downloadExplicitly = Effect.fn("desktop.updates.download")(function* (
    accepts?: (version: string) => boolean,
  ) {
    const result = yield* downloadAvailableUpdate("explicit", undefined, accepts);
    return {
      accepted: result.accepted,
      completed: result.completed,
      state: yield* Ref.get(updateStateRef),
    };
  });

  return DesktopUpdates.of({
    getState: Ref.get(updateStateRef),
    isActionActive: activeUpdateAction.pipe(Effect.map(Option.isSome)),
    stopPreparationForQuit: Effect.gen(function* () {
      const attempt = preparation;
      if (!attempt) return;
      yield* Deferred.succeed(attempt.stop, undefined);
      yield* Deferred.await(attempt.done);
    }),
    isInstallActive: installerReserved,
    // SCIENT-FORK:START — the installer checks again after the notice.
    canAutomaticallyInstall: Effect.gen(function* () {
      const version = (yield* Ref.get(updateStateRef)).downloadedVersion;
      if (!version || Option.getOrNull(yield* Ref.get(previousHandoff)) === version) return false;
      if (
        (yield* electronUpdater.authorizedNativeVersion) === version &&
        (yield* electronUpdater.readyNativeVersion) !== version
      )
        return false;
      return !(yield* downloadedFileMissing);
    }),
    // SCIENT-FORK:END
    // SCIENT-FORK: finish bookkeeping for an already-authorized native install at Quit.
    finishPreparedNativeInstallOnQuit: Effect.fn(
      "DesktopUpdates.finishPreparedNativeInstallOnQuit",
    )(function* (safe) {
      const version = yield* electronUpdater.authorizedNativeVersion;
      if (version === null) return "none" as const;
      if (!(yield* safe)) return "confirm" as const;
      // No new authorization, download, or wait. Reuse both saves and the normal handoff.
      const result = yield* installDownloadedUpdate(
        version,
        { automatic: { reason: "quit", safe } },
        true,
      );
      if ("quitFallback" in result && result.quitFallback) return result.quitFallback;
      if (!result.accepted || result.failed) {
        if (yield* installerReserved) return "cancel" as const;
        yield* logUpdaterWarning("Quit continuing without native update bookkeeping", {
          version,
          accepted: result.accepted,
        });
      }
      return "proceed" as const;
    }),
    subscribe: stateMutex.withPermits(1)(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(stateChanges);
        const latest = yield* Ref.get(updateStateRef);
        return { latest, changes: Stream.fromSubscription(subscription) };
      }),
    ),
    emitState,
    disabledReason: Ref.get(updateStateRef).pipe(
      Effect.flatMap((state) => resolveStateDisabledReason(state.channel)),
    ),
    configure: Effect.gen(function* () {
      const context = yield* Effect.context<never>();
      // Runs synchronously up to the first await, so a check's outcome is applied before the
      // check's promise resolves and wakes the actions waiting on it.
      const runEffect = (effect: Effect.Effect<void>) => {
        void Effect.runPromiseWith(context)(effect);
      };

      // SCIENT-FORK:START — before runtime selection, the packaged feed is the active default.
      const packagedProvider = Option.isSome(appUpdateYmlConfig)
        ? appUpdateYmlConfig.value.provider
        : undefined;
      if (!mockUpdates && policy.feedUrl === undefined && packagedProvider !== undefined) {
        yield* Ref.set(
          updateSourceKindRef,
          DesktopUpdateOutcomes.updateSourceKind({
            administratorFeed: false,
            defaultProvider: packagedProvider,
          }),
        );
      }
      // SCIENT-FORK:END

      // SCIENT-FORK: before the first summary, which reports how long it has waited.
      yield* loadReadyRecord;
      yield* loadCardDismissRecord;
      const notAppliedInstall = yield* readNotAppliedInstall;
      // SCIENT-FORK: don't loop if the old binary was reopened.
      yield* Ref.set(previousHandoff, notAppliedInstall.version);
      if (Option.isSome(notAppliedInstall.version)) {
        if (notAppliedInstall.pendingMs === 0) {
          yield* flagNotAppliedInstall(notAppliedInstall.version.value);
        } else {
          // Decide once the installer has had time to finish; it usually ends this process first.
          yield* Effect.sleep(Duration.millis(notAppliedInstall.pendingMs)).pipe(
            Effect.andThen(readNotAppliedInstall),
            Effect.flatMap(({ version, pendingMs }) =>
              Option.isNone(version) || pendingMs > 0
                ? Effect.void
                : flagNotAppliedInstall(version.value).pipe(
                    Effect.andThen(
                      updateState((state) => ({ ...state, notAppliedVersion: version.value })),
                    ),
                  ),
            ),
            Effect.forkScoped,
          );
        }
      }

      if (
        mockUpdates &&
        !(environment.safetyEnvelopeEnabled && !SCIENT_DESKTOP_IDENTITY.autoUpdateEnabled)
      ) {
        yield* electronUpdater.setFeedURL({
          provider: "generic",
          url: `http://localhost:${config.mockUpdateServerPort}`,
        } as ElectronUpdater.ElectronUpdaterFeedUrl);
      } else if (policy.feedUrl !== undefined) {
        // The administrator's mirror replaces the GitHub feed baked into app-update.yml.
        yield* electronUpdater.setFeedURL({
          provider: "generic",
          url: policy.feedUrl,
        } as ElectronUpdater.ElectronUpdaterFeedUrl);
      }

      const settings = yield* desktopSettings.get;
      const disabledReason = yield* resolveDisabledReason;
      // A blocked nightly channel still lets the user switch back to stable, so it stays updatable.
      yield* Ref.set(
        desktopState.canInstallUpdates,
        !manualInstall && Option.isNone(disabledReason),
      );
      yield* setState(
        yield* baseUpdateState(
          settings.updateChannel,
          Option.orElse(disabledReason, () => channelBlockedReason(settings.updateChannel)),
        ),
      );
      // SCIENT-FORK:START — summaries for the app's lifetime, also when updates are off.
      const summaryChanges = yield* PubSub.subscribe(stateChanges);
      yield* outcomes
        .summaries(yield* Ref.get(updateStateRef), Stream.fromSubscription(summaryChanges))
        .pipe(Effect.forkScoped);
      // SCIENT-FORK:END
      if (Option.isSome(disabledReason)) {
        // The menu loads the saved language after the updater publishes its initial state.
        const refreshMessage = Effect.gen(function* () {
          const message = Option.getOrNull(yield* resolveDisabledReason);
          const state = yield* Ref.get(updateStateRef);
          if (state.status === "disabled" && state.message !== message) {
            yield* setState({ ...state, message });
          }
        });
        const unsubscribe = onLocaleChange(() => runEffect(refreshMessage));
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
        return;
      }
      yield* Ref.set(updaterConfiguredRef, true);
      // SCIENT-FORK: background downloads live as long as the configured updater.
      yield* Ref.set(autoDownloadScopeRef, Option.some(yield* Scope.Scope));

      yield* electronUpdater.setAutoDownload(false);
      yield* electronUpdater.setAutoInstallOnAppQuit(false);
      yield* applyAutoUpdaterChannel(settings.updateChannel);
      yield* electronUpdater.setDisableDifferentialDownload(
        isArm64HostRunningIntelBuild(environment.runtimeInfo),
      );

      if (isArm64HostRunningIntelBuild(environment.runtimeInfo)) {
        yield* logUpdaterInfo(
          "Apple Silicon host detected while running Intel build; updates will switch to arm64 packages",
        );
      }

      yield* electronUpdater.on("checking-for-update", () => {
        runEffect(
          logUpdaterInfo("looking for updates").pipe(
            Effect.withSpan("desktop.updates.handleCheckingForUpdate"),
          ),
        );
      });
      yield* electronUpdater.on("update-available", (info: unknown) => {
        runEffect(handleUpdateAvailable(info));
      });
      yield* electronUpdater.on("update-not-available", () => {
        runEffect(handleUpdateNotAvailable);
      });
      yield* electronUpdater.on("error", (error: unknown) => {
        // A forwarded native error must not restart a backend that is still stopping.
        if (preparingInstall) preparingInstall.error = Option.some(error);
        else runEffect(handleUpdaterError(error));
      });
      if (manualInstall) return yield* startUpdatePollers;
      yield* electronUpdater.on("download-progress", (progress: unknown) => {
        runEffect(handleDownloadProgress(progress));
      });
      yield* electronUpdater.on("update-downloaded", (info: unknown) => {
        runEffect(handleUpdateDownloaded(info));
      });

      yield* startUpdatePollers;
    }).pipe(Effect.withSpan("desktop.updates.configure")),
    setChannel: Effect.fn("desktop.updates.setChannel")(function* (
      nextChannel: DesktopUpdateChannel,
      options?: { readonly minimumVersion?: string | undefined },
    ) {
      yield* Effect.annotateCurrentSpan({ channel: nextChannel });
      if ((yield* electronUpdater.authorizedNativeVersion) !== null) {
        return yield* new DesktopUpdateActionInProgressError({
          action: "install",
          requestedChannel: nextChannel,
        });
      }
      if (Option.isSome(channelBlockedReason(nextChannel))) {
        return yield* new DesktopUpdateChannelManagedError({
          channel: nextChannel,
          policyMessage: policy.message ?? "Your administrator manages Scient updates.",
        });
      }
      // A background check holds the updater only briefly, so wait it out instead of refusing.
      const activeAction = yield* tryStartChannelChange.pipe(
        Effect.repeat({
          while: (active) => Option.isSome(active) && active.value === "check",
          schedule: Schedule.spaced(CHANNEL_CHANGE_RETRY_DELAY),
          times: CHANNEL_CHANGE_RETRIES,
        }),
      );
      if (Option.isSome(activeAction)) {
        return yield* new DesktopUpdateActionInProgressError({
          action: activeAction.value === "install-recovery" ? "install" : activeAction.value,
          requestedChannel: nextChannel,
        });
      }

      return yield* Effect.gen(function* () {
        const previousFloor = yield* Ref.getAndSet(
          releaseFloorRef,
          Option.fromNullishOr(options?.minimumVersion),
        );
        const state = yield* Ref.get(updateStateRef);
        const retained = state.downloadedVersion ?? state.availableVersion;
        // A build from another track re-checks, so retrying a track switch finds an older release.
        // So does a retained offer below the new floor, which must not install.
        if (
          nextChannel === state.channel &&
          // SCIENT-FORK: the running build's channel knows Beta.
          nextChannel === runningChannel &&
          (retained === null || (yield* offerable(retained, state)))
        ) {
          return state;
        }

        const settingsChange = yield* desktopSettings.setUpdateChannel(nextChannel).pipe(
          Effect.onError(() => Ref.set(releaseFloorRef, previousFloor)),
          Effect.mapError(
            (cause) => new DesktopUpdateChannelPersistenceError({ channel: nextChannel, cause }),
          ),
        );
        // SCIENT-FORK:START — settings may keep the current track instead of the requested one.
        const effectiveChannel = settingsChange.settings.updateChannel;
        yield* Effect.annotateCurrentSpan({ effectiveChannel });
        if (effectiveChannel !== nextChannel && effectiveChannel === state.channel) {
          // The kept track keeps its own floor, as after a failed save.
          yield* Ref.set(releaseFloorRef, previousFloor);
          return state;
        }
        // SCIENT-FORK:END

        const disabledReason = yield* resolveDisabledReason;
        yield* setState(yield* baseUpdateState(effectiveChannel, disabledReason));

        if (Option.isSome(disabledReason) || !(yield* Ref.get(updaterConfiguredRef))) {
          return yield* Ref.get(updateStateRef);
        }

        yield* applyAutoUpdaterChannel(effectiveChannel);
        // Only leaving the running build's track can need an older release.
        yield* checkForUpdates("channel-change", "held", effectiveChannel !== runningChannel);
        return yield* Ref.get(updateStateRef);
      }).pipe(Effect.ensuring(finishUpdateAction("channel")));
    }),
    check: Effect.fn("desktop.updates.check")(function* (
      reason: string,
      options?: { readonly allowDowngrade?: boolean },
    ) {
      yield* Effect.annotateCurrentSpan({ reason });
      if (!(yield* Ref.get(updaterConfiguredRef))) {
        return {
          checked: false,
          state: yield* Ref.get(updateStateRef),
        };
      }
      const checked = yield* checkForUpdates(reason, "acquire", options?.allowDowngrade === true);
      return {
        checked,
        state: yield* Ref.get(updateStateRef),
      };
    }),
    download: downloadExplicitly(),
    downloadAccepted: downloadExplicitly,
    install: installWithExpectedVersion().pipe(
      Effect.map(({ accepted, completed, state }) => ({ accepted, completed, state })),
    ),
    // SCIENT-FORK:START — options pass through.
    installPrepared: Effect.fn("DesktopUpdates.installPrepared")(
      function (expectedVersion, options) {
        return installWithExpectedVersion(expectedVersion, options);
      },
    ),
    noteAutomaticInstallSkipped: Effect.fn("DesktopUpdates.noteAutomaticInstallSkipped")(
      function* (reason) {
        const version = (yield* Ref.get(updateStateRef)).downloadedVersion;
        if (version === null || compareSemverVersions(version, environment.appVersion) <= 0) return;
        yield* outcomes.installSkipped("quit", reason, version);
      },
    ),
    installReadyUpdateAtLaunch,
    dismissReadyCard: Effect.fn("DesktopUpdates.dismissReadyCard")(function* (version: string) {
      const now = yield* Clock.currentTimeMillis;
      const dismissedUntil = now + UPDATE_READY_CARD_DISMISS_MS;
      yield* Ref.set(cardDismissRef, Option.some({ version, dismissedUntil }));
      yield* writeCardDismissRecord.pipe(
        Effect.catch((error) =>
          logUpdaterWarning("Could not record the update card dismissal.", {
            errorTag: error._tag,
          }),
        ),
      );
      return yield* updateState((current) => ({
        ...current,
        readyCardDismissedUntil: dismissedUntil,
      }));
    }),
    setPreparedForRestart: Effect.fn("DesktopUpdates.setPreparedForRestart")(function* (
      version: string | null,
    ) {
      yield* Ref.set(preparedVersionRef, Option.fromNullishOr(version));
      yield* updateState((current) => {
        const wantPrepared =
          current.downloadedVersion !== null &&
          version !== null &&
          version === current.downloadedVersion;
        const hasPrepared = current.preparedForRestart === true;
        if (wantPrepared === hasPrepared) return current;
        if (wantPrepared) return { ...current, preparedForRestart: true };
        const { preparedForRestart: _cleared, ...rest } = current;
        return rest;
      });
    }),
    downloadedFileFor: Effect.fn("DesktopUpdates.downloadedFileFor")(function* (version: string) {
      const state = yield* Ref.get(updateStateRef);
      if (state.downloadedVersion === version) {
        const direct = yield* Ref.get(downloadedFileRef);
        if (Option.isSome(direct)) {
          const exists = yield* fileSystem
            .exists(direct.value)
            .pipe(Effect.orElseSucceed(() => false));
          if (exists) return direct.value;
        }
      }
      const ready = yield* Ref.get(readyRecordRef);
      if (
        Option.isSome(ready) &&
        ready.value.version === version &&
        ready.value.downloadedFile !== undefined
      ) {
        const exists = yield* fileSystem
          .exists(ready.value.downloadedFile)
          .pipe(Effect.orElseSucceed(() => false));
        if (exists) return ready.value.downloadedFile;
      }
      return null;
    }),
    // SCIENT-FORK:END
  });
});

export const layer = Layer.effect(DesktopUpdates, make);

// SCIENT-OWNED: cross-process update installation session coordination.
// Survives old-app exit, installer/helper swap, new-app launch, repeated clicks,
// file/link activations, ordinary Quit silent installs, system sleep, and crashes.
// oxlint-disable effecttsgo/node-builtin-import -- Synchronous startup/helper coordination uses atomic fs primitives before Effect layers boot.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { compareSemverVersions } from "@t3tools/shared/semver";

const DESKTOP_UPDATE_SESSION_FILE = "desktop-update-session.json";
export const DESKTOP_UPDATE_SESSION_TTL_MS = 10 * 60_000;
const DESKTOP_UPDATE_SLEEP_GRACE_MS = 5 * 60_000;
const MAX_PENDING_ACTIVATIONS = 32;

export const UpdateInstallStageSchema = Schema.Literals([
  "saving",
  "preparing",
  "stopping",
  "installing",
  "launching",
  "starting-backend",
  "restoring-workspace",
  "usable",
  "failed",
]);
export type UpdateInstallStage = typeof UpdateInstallStageSchema.Type;

export const UpdateInstallModeSchema = Schema.Literals([
  "click",
  "quit",
  "idle",
  "launch",
  "background-idle",
]);
export type UpdateInstallMode = typeof UpdateInstallModeSchema.Type;

export const PendingUpdateActivationSchema = Schema.Struct({
  kind: Schema.Literals(["open-url", "open-file", "activate", "cli"]),
  value: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  receivedAt: Schema.Number,
});
export type PendingUpdateActivation = typeof PendingUpdateActivationSchema.Type;

export const QuietRelaunchWindowModeSchema = Schema.Literals([
  "windowless",
  "hidden",
  "minimized",
  "unfocused-background",
]);
export type QuietRelaunchWindowMode = typeof QuietRelaunchWindowModeSchema.Type;

export const UpdateInstallSessionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  attemptId: Schema.String,
  fromVersion: Schema.String,
  targetVersion: Schema.String,
  installMode: UpdateInstallModeSchema,
  stage: UpdateInstallStageSchema,
  reopenAfterInstall: Schema.Boolean,
  visibleProgress: Schema.Boolean,
  preserveQuietRelaunch: Schema.Boolean,
  explicitReopenRequested: Schema.optionalKey(Schema.Boolean),
  quietWindowMode: Schema.optionalKey(QuietRelaunchWindowModeSchema),
  startedAt: Schema.Number,
  stageStartedAt: Schema.Number,
  updatedAt: Schema.Number,
  /** Last heartbeat from the owning app or native helper/installer (never bumped by user click retries). */
  progressUpdatedAt: Schema.optionalKey(Schema.Number),
  expiresAt: Schema.Number,
  ownerPid: Schema.Number,
  helperPid: Schema.optionalKey(Schema.Number),
  // A progress observer is not evidence that an installer is still running.
  progressHelperPid: Schema.optionalKey(Schema.Number),
  installerWillRelaunch: Schema.optionalKey(Schema.Boolean),
  newAppPid: Schema.optionalKey(Schema.Number),
  progressPercent: Schema.optionalKey(Schema.Number),
  detail: Schema.optionalKey(Schema.String),
  errorMessage: Schema.optionalKey(Schema.String),
  sleepExtendedMs: Schema.optionalKey(Schema.Number),
  pendingActivations: Schema.Array(PendingUpdateActivationSchema),
});
export type UpdateInstallSession = typeof UpdateInstallSessionSchema.Type;

const decodeSession = Schema.decodeUnknownOption(Schema.fromJsonString(UpdateInstallSessionSchema));
const encodeSession = Schema.encodeSync(Schema.fromJsonString(UpdateInstallSessionSchema));

export function sessionFilePath(baseDir: string): string {
  return NodePath.join(baseDir, "runtime", DESKTOP_UPDATE_SESSION_FILE);
}

/** A second launch may reveal a silent update, but must not duplicate an existing window.
 * The owner itself can still hand progress off just before it exits.
 */
export function shouldStartProgressHelper(
  session: UpdateInstallSession,
  ownerWasShowingProgress: boolean,
  isAlive: (pid: number | undefined) => boolean = isProcessAlive,
): boolean {
  if (isAlive(session.helperPid) || isAlive(session.progressHelperPid)) return false;
  return !ownerWasShowingProgress || !isAlive(session.ownerPid);
}

export function isProcessAlive(pid: number | undefined): boolean {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    // EPERM means the process exists under another privilege context.
    return code === "EPERM";
  }
}

export function readUpdateInstallSessionSync(path: string): UpdateInstallSession | null {
  try {
    const raw = NodeFS.readFileSync(path, "utf8");
    const decoded = decodeSession(raw);
    return decoded._tag === "Some" ? decoded.value : null;
  } catch {
    return null;
  }
}

export function writeUpdateInstallSessionSync(
  path: string,
  session: UpdateInstallSession,
): boolean {
  const dir = NodePath.dirname(path);
  const tmp = `${path}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.writeFileSync(tmp, `${encodeSession(session)}\n`, "utf8");
    let renamed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        NodeFS.renameSync(tmp, path);
        renamed = true;
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (attempt === 2 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) {
          throw error;
        }
        // Brief spin-free yield is unavailable synchronously; retry direct replace on Windows locks.
        try {
          NodeFS.copyFileSync(tmp, path);
          NodeFS.rmSync(tmp, { force: true });
          renamed = true;
          break;
        } catch {
          // Retry on next iteration.
        }
      }
    }
    return renamed;
  } catch {
    try {
      NodeFS.rmSync(tmp, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
    return false;
  }
}

export function removeUpdateInstallSessionSync(path: string): void {
  try {
    NodeFS.rmSync(path, { force: true });
  } catch {
    // Ignore missing file.
  }
}

const SESSION_LOCK_STALE_MS = 5_000;
const SESSION_LOCK_WAIT_MS = 350;

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Fallback when SharedArrayBuffer is unavailable in restricted contexts.
    // oxlint-disable-next-line effecttsgo/global-date -- bounded synchronous lock retry
    const end = Date.now() + ms;
    // oxlint-disable-next-line effecttsgo/global-date -- bounded synchronous lock retry
    while (Date.now() < end) {
      // spin briefly
    }
  }
}

/**
 * Serialized atomic read-modify-write for cross-process updates to the session file.
 * Prevents concurrent updates (e.g. exiting app, helper progress, second-instance activation)
 * from clobbering `pendingActivations` or `explicitReopenRequested`.
 */
export function mutateUpdateInstallSessionSync(
  path: string,
  updater: (current: UpdateInstallSession | null) => UpdateInstallSession | null,
): UpdateInstallSession | null {
  const dir = NodePath.dirname(path);
  const lockPath = `${path}.lock`;
  try {
    NodeFS.mkdirSync(dir, { recursive: true });
  } catch {
    // Best effort; write will handle failure.
  }

  let lockAcquired = false;
  // oxlint-disable-next-line effecttsgo/global-date -- lock timeout
  const deadline = Date.now() + SESSION_LOCK_WAIT_MS;
  while (true) {
    try {
      const fd = NodeFS.openSync(lockPath, "wx");
      try {
        NodeFS.writeSync(fd, `${process.pid}\n`);
      } finally {
        NodeFS.closeSync(fd);
      }
      lockAcquired = true;
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "EEXIST") break;
      try {
        const stat = NodeFS.statSync(lockPath);
        // oxlint-disable-next-line effecttsgo/global-date -- stale lock detection
        if (Date.now() - stat.mtimeMs > SESSION_LOCK_STALE_MS) {
          NodeFS.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        // Lock was just released.
        continue;
      }
      // oxlint-disable-next-line effecttsgo/global-date -- lock timeout
      if (Date.now() >= deadline) break;
      sleepSync(12);
    }
  }

  try {
    const current = readUpdateInstallSessionSync(path);
    const next = updater(current);
    if (next === null) {
      removeUpdateInstallSessionSync(path);
      return null;
    }
    if (next !== current) {
      writeUpdateInstallSessionSync(path, next);
    }
    return next;
  } finally {
    if (lockAcquired) {
      try {
        NodeFS.rmSync(lockPath, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}

export type SessionLivenessDecision =
  | { readonly kind: "inactive" }
  | { readonly kind: "stale"; readonly reason: string; readonly session: UpdateInstallSession }
  | { readonly kind: "superseded"; readonly session: UpdateInstallSession }
  | { readonly kind: "active-old-version"; readonly session: UpdateInstallSession }
  | { readonly kind: "active-new-version"; readonly session: UpdateInstallSession };

/**
 * Pure liveness & ownership classification of a persisted update session.
 * Guarantees stale or crashed attempts never deadlock startup, while active installs
 * prevent old workspaces from opening or duplicate launches from racing.
 */
export function evaluateSessionLiveness(input: {
  readonly session: UpdateInstallSession | null;
  readonly now: number;
  readonly runningVersion: string;
  readonly currentPid: number;
  readonly isPidAlive?: (pid: number | undefined) => boolean;
}): SessionLivenessDecision {
  const { session, now, runningVersion, currentPid } = input;
  const checkAlive = input.isPidAlive ?? isProcessAlive;
  if (session === null) return { kind: "inactive" };
  if (session.stage === "usable") return { kind: "inactive" };

  // Running an even newer version than target means this session is obsolete.
  if (compareSemverVersions(runningVersion, session.targetVersion) > 0) {
    return { kind: "superseded", session };
  }

  // Clock rollback or expired lease without active helper/newApp -> stale.
  if (
    !Number.isFinite(session.expiresAt) ||
    !Number.isFinite(session.startedAt) ||
    session.startedAt > now + 60_000
  ) {
    return { kind: "stale", reason: "invalid-timestamps", session };
  }

  // The installing app itself (currentPid === session.ownerPid) is alive while it handles
  // open-url/open-file/second-instance events during saving, preparing, or stopping!
  const ownerAlive = session.ownerPid === currentPid || checkAlive(session.ownerPid);
  const helperAlive = session.helperPid !== undefined && checkAlive(session.helperPid);
  const newAppAlive =
    session.newAppPid !== undefined &&
    session.newAppPid !== currentPid &&
    checkAlive(session.newAppPid);

  if (now > session.expiresAt && !helperAlive) {
    return { kind: "stale", reason: "expired", session };
  }

  if (runningVersion === session.targetVersion) {
    if (session.stage === "failed") {
      return { kind: "stale", reason: "target-already-running-after-failure", session };
    }
    return { kind: "active-new-version", session };
  }

  // Running fromVersion (or an older version than targetVersion):
  if (session.stage === "failed") {
    return { kind: "stale", reason: "failed", session };
  }

  // During early stages (saving/preparing/stopping), only ownerPid holds the install.
  // If ownerPid died before handing off to helper/installer, this session crashed -> stale!
  if (
    (session.stage === "saving" || session.stage === "preparing" || session.stage === "stopping") &&
    !ownerAlive &&
    !helperAlive
  ) {
    return { kind: "stale", reason: "owner-exited-before-handoff", session };
  }

  // During installing/launching, either helperPid or a detached OS installer (Squirrel/NSIS)
  // may be running. Measure grace strictly from owner/helper progress heartbeat (NOT user clicks!)
  // so repeated reopen attempts on a dead installer never extend the grace window forever.
  const lastHeartbeat = session.progressUpdatedAt ?? session.stageStartedAt;
  if (
    (session.stage === "installing" || session.stage === "launching") &&
    !ownerAlive &&
    !helperAlive &&
    !newAppAlive
  ) {
    if (session.helperPid !== undefined && now - lastHeartbeat > 15_000) {
      return { kind: "stale", reason: "helper-exited-without-target", session };
    }
    // For OS installers without helperPid (e.g. Squirrel/NSIS), respect heartbeat + 3m grace.
    if (session.helperPid === undefined && now - lastHeartbeat > 180_000) {
      return { kind: "stale", reason: "installer-grace-elapsed", session };
    }
  }

  return { kind: "active-old-version", session };
}

/**
 * Pure update to append an activation request without dropping files/links or creating duplicates.
 * Explicit user activation during a silent Quit or quiet background install flips the session
 * to show progress and reopen once cleanly, WITHOUT refreshing `progressUpdatedAt`.
 */
export function appendPendingActivation(
  session: UpdateInstallSession,
  activation: PendingUpdateActivation,
  options: { readonly revealProgress?: boolean } = {},
): UpdateInstallSession {
  const existing = session.pendingActivations;
  let nextActivations = existing;

  const isDuplicateBareActivate =
    activation.kind === "activate" &&
    activation.value === undefined &&
    existing.some((item) => item.kind === "activate" && item.value === undefined);

  const isDuplicateValue =
    activation.value !== undefined &&
    existing.some((item) => item.kind === activation.kind && item.value === activation.value);

  if (!isDuplicateBareActivate && !isDuplicateValue) {
    nextActivations = [...existing, activation].slice(-MAX_PENDING_ACTIVATIONS);
  }

  const reveal = options.revealProgress !== false;
  const nextExplicitReopen = reveal ? true : session.explicitReopenRequested;
  return {
    ...session,
    reopenAfterInstall: true,
    visibleProgress: reveal ? true : session.visibleProgress,
    ...(nextExplicitReopen !== undefined ? { explicitReopenRequested: nextExplicitReopen } : {}),
    // Once the person explicitly clicked/opened Scient, do not hide the window on relaunch.
    preserveQuietRelaunch: reveal ? false : session.preserveQuietRelaunch,
    updatedAt: activation.receivedAt,
    pendingActivations: nextActivations,
  };
}

export function transitionSessionStage(
  session: UpdateInstallSession,
  stage: UpdateInstallStage,
  now: number,
  extra: {
    readonly detail?: string | undefined;
    readonly progressPercent?: number | undefined;
    readonly errorMessage?: string | undefined;
    readonly helperPid?: number | undefined;
    readonly newAppPid?: number | undefined;
    readonly reopenAfterInstall?: boolean | undefined;
    readonly visibleProgress?: boolean | undefined;
  } = {},
): UpdateInstallSession {
  const stageChanged = session.stage !== stage;
  // Once the user explicitly requested reopen/progress (e.g. clicking Scient during a silent Quit
  // install), NEVER allow a subsequent stage update to downgrade reopenAfterInstall/visibleProgress
  // back to false!
  const explicitReopen =
    session.explicitReopenRequested === true || session.pendingActivations.length > 0;
  const nextReopen =
    extra.reopenAfterInstall !== undefined
      ? explicitReopen
        ? true
        : extra.reopenAfterInstall
      : session.reopenAfterInstall;
  const nextVisible =
    extra.visibleProgress !== undefined
      ? explicitReopen
        ? true
        : extra.visibleProgress
      : session.visibleProgress;

  return {
    ...session,
    stage,
    stageStartedAt: stageChanged ? now : session.stageStartedAt,
    updatedAt: now,
    progressUpdatedAt: now,
    expiresAt: Math.max(session.expiresAt, now + DESKTOP_UPDATE_SESSION_TTL_MS),
    reopenAfterInstall: nextReopen,
    visibleProgress: nextVisible,
    ...(extra.detail !== undefined ? { detail: extra.detail } : {}),
    ...(extra.progressPercent !== undefined ? { progressPercent: extra.progressPercent } : {}),
    ...(extra.errorMessage !== undefined ? { errorMessage: extra.errorMessage } : {}),
    ...(extra.helperPid !== undefined ? { helperPid: extra.helperPid } : {}),
    ...(extra.newAppPid !== undefined ? { newAppPid: extra.newAppPid } : {}),
  };
}

export function extendSessionForSleep(
  session: UpdateInstallSession,
  sleepDurationMs: number,
  now: number,
): UpdateInstallSession {
  const extension = Math.max(DESKTOP_UPDATE_SLEEP_GRACE_MS, sleepDurationMs);
  return {
    ...session,
    updatedAt: now,
    expiresAt: Math.max(session.expiresAt, now) + extension,
    sleepExtendedMs: (session.sleepExtendedMs ?? 0) + extension,
  };
}

/** Truthful, user-facing stage copy for the independent progress window. */
export function describeUpdateProgressStage(
  session: Pick<
    UpdateInstallSession,
    "stage" | "targetVersion" | "detail" | "errorMessage" | "stageStartedAt"
  >,
  now: number,
): {
  readonly title: string;
  readonly detail: string;
  readonly longWait: boolean;
  readonly showRecovery: boolean;
  readonly failed: boolean;
} {
  const stageElapsedMs = Math.max(0, now - session.stageStartedAt);
  const longWait =
    session.stage !== "failed" && session.stage !== "usable" && stageElapsedMs >= 15_000;
  const showRecovery =
    session.stage === "failed" || (session.stage !== "usable" && stageElapsedMs >= 45_000);

  if (session.stage === "failed") {
    return {
      title: `Could not finish updating to Scient ${session.targetVersion}`,
      detail:
        session.errorMessage ??
        "Scient stayed safe on your previous version. You can retry or reopen Scient.",
      longWait: false,
      showRecovery: true,
      failed: true,
    };
  }

  const baseTitle: Record<Exclude<UpdateInstallStage, "failed" | "usable">, string> = {
    saving: "Saving your work…",
    preparing: `Preparing Scient ${session.targetVersion}…`,
    stopping: "Closing Scient to apply the update…",
    installing: `Installing Scient ${session.targetVersion}…`,
    launching: `Starting Scient ${session.targetVersion}…`,
    "starting-backend": "Starting workspace services…",
    "restoring-workspace": "Opening your workspace…",
  };

  const title =
    session.stage === "usable"
      ? `Scient ${session.targetVersion} is ready`
      : baseTitle[session.stage];

  const defaultDetail = longWait
    ? "This is taking longer than usual. Your workspaces and files are safe."
    : session.stage === "saving"
      ? "Making sure open editors and drafts are saved before restarting."
      : session.stage === "installing"
        ? "Scient will reopen automatically once installation finishes."
        : "Your projects and open threads will reopen automatically.";

  return {
    title,
    detail: session.detail?.trim() || defaultDetail,
    longWait,
    showRecovery,
    failed: false,
  };
}

// SCIENT-OWNED: independent Electron update progress window & cross-process launch coordinator.
// Shows immediate visible progress (<100ms) on explicit restarts, watches session updates across
// processes, hands off to detached native progress without blocking single-instance locks,
// consumes queued activations once, replays activations on cancel, and gates completion strictly.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import type * as Electron from "electron";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { escapeHtml, renderHtml } from "../../DesktopHtml.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../../app/DesktopObservability.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronTheme from "../../electron/ElectronTheme.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import {
  resolveMacRunningAppBundle,
  resolveMacUpdateHelperPath,
  spawnMacFallbackProgressHelper,
} from "../updatePreparation/MacUpdateStaging.ts";
import {
  resolveWindowsVersionedInstallDir,
  spawnWindowsFallbackProgress,
} from "../updatePreparation/WindowsUpdateStaging.ts";
import {
  appendPendingActivation,
  DESKTOP_UPDATE_SESSION_TTL_MS,
  describeUpdateProgressStage,
  evaluateSessionLiveness,
  extendSessionForSleep,
  isProcessAlive,
  mutateUpdateInstallSessionSync,
  readUpdateInstallSessionSync,
  removeUpdateInstallSessionSync,
  sessionFilePath,
  shouldStartProgressHelper,
  transitionSessionStage,
  writeUpdateInstallSessionSync,
  type PendingUpdateActivation,
  type QuietRelaunchWindowMode,
  type UpdateInstallMode,
  type UpdateInstallSession,
  type UpdateInstallStage,
} from "./session.ts";
import progressTemplate from "./updateProgress.html?raw";

const ACTION_ORIGIN = "https://update-progress.invalid";
const PROGRESS_SHOW_TIMEOUT = "500 millis";
const { logInfo, logWarning } = makeComponentLogger("desktop-update-coordinator");

function buildUpdateProgressDataUrl(
  dark: boolean,
  session: UpdateInstallSession,
  now: number,
): string {
  const view = describeUpdateProgressStage(session, now);
  const progressBar =
    typeof session.progressPercent === "number" && Number.isFinite(session.progressPercent)
      ? `<div class="progress-track"><div class="progress-fill"></div></div>`
      : "";
  const actions = view.showRecovery
    ? `<div class="actions">${
        view.failed
          ? `<a class="button primary" href="${ACTION_ORIGIN}/open-existing">Reopen Scient</a>`
          : ""
      }<a class="button" href="${ACTION_ORIGIN}/open-logs">Open logs</a><a class="button" href="${ACTION_ORIGIN}/quit">Quit</a></div>`
    : "";
  const clampedPercent =
    typeof session.progressPercent === "number" && Number.isFinite(session.progressPercent)
      ? `${Math.max(0, Math.min(100, Math.round(session.progressPercent)))}%`
      : "0%";

  const html = renderHtml(progressTemplate, {
    background: dark ? "#141416" : "#ffffff",
    foreground: dark ? "#f4f4f6" : "#18181b",
    muted: dark ? "#a1a1aa" : "#52525b",
    track: dark ? "#27272a" : "#e4e4e7",
    accent: dark ? "#f4f4f6" : "#18181b",
    accentForeground: dark ? "#18181b" : "#ffffff",
    danger: dark ? "#f87171" : "#dc2626",
    indicatorClass: view.failed ? " failed" : "",
    title: escapeHtml(view.title),
    detail: escapeHtml(view.detail),
    progressWidth: clampedPercent,
    progressBar,
    actions,
  });
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Ensures a detached native progress window owns the session when the old Electron process is
 * exiting or intercepting an activation after exit. Returns the spawned helper PID if started.
 */
export function ensureDetachedNativeProgress(input: {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly execPath: string;
  readonly envInstallDir?: string | undefined;
  readonly logDir: string;
  readonly sessionPath: string;
  readonly session: UpdateInstallSession;
  readonly ownerWasShowingProgress: boolean;
}): number | undefined {
  if (!input.isPackaged) return undefined;
  if (!shouldStartProgressHelper(input.session, input.ownerWasShowingProgress)) {
    return undefined;
  }
  let pid: number | undefined;
  if (input.platform === "darwin") {
    const helperPath = resolveMacUpdateHelperPath(input.resourcesPath);
    const fallbackAppPath = resolveMacRunningAppBundle(input.execPath);
    pid = spawnMacFallbackProgressHelper({
      helperPath,
      sessionPath: input.sessionPath,
      fallbackAppPath,
      logDir: input.logDir,
    });
  } else if (input.platform === "win32") {
    const installDir = resolveWindowsVersionedInstallDir({
      execPath: input.execPath,
      envInstallDir: input.envInstallDir,
    });
    const bundledLauncher = `${input.resourcesPath}\\windows-launcher\\scient-win-launcher.exe`;
    pid = spawnWindowsFallbackProgress({
      launcherSourcePath: bundledLauncher,
      installDir,
      execPath: input.execPath,
      sessionPath: input.sessionPath,
      logDir: input.logDir,
    });
  }
  if (pid !== undefined) {
    // An activation is not an installer heartbeat. Keep the original grace deadline.
    const progressHelperPid = pid;
    mutateUpdateInstallSessionSync(input.sessionPath, (current) =>
      current?.attemptId === input.session.attemptId && !isProcessAlive(current.progressHelperPid)
        ? { ...current, progressHelperPid }
        : current,
    );
  }
  return pid;
}

export type LaunchCoordinationOutcome =
  | { readonly action: "continue"; readonly adoptedSession: UpdateInstallSession | null }
  | { readonly action: "wait-and-exit"; readonly session: UpdateInstallSession };

export class DesktopUpdateCoordinator extends Context.Service<
  DesktopUpdateCoordinator,
  {
    /** Absolute path to `<baseDir>/runtime/desktop-update-session.json`. */
    readonly sessionPath: string;
    /** Begins a coordinated install session and shows progress immediately (<100ms) if visible. */
    readonly beginSession: (input: {
      readonly attemptId: string;
      readonly targetVersion: string;
      readonly installMode: UpdateInstallMode;
      readonly reopenAfterInstall: boolean;
      readonly visibleProgress: boolean;
      readonly preserveQuietRelaunch: boolean;
      readonly quietWindowMode?: QuietRelaunchWindowMode | undefined;
    }) => Effect.Effect<UpdateInstallSession>;
    /** True when the most recent visible `beginSession` confirmed the progress window showed. */
    readonly ackConfirmedVisible?: Effect.Effect<boolean>;
    /** Advances the current session's stage and updates the independent progress surface. */
    readonly updateStage: (
      stage: UpdateInstallStage,
      extra?: {
        readonly detail?: string | undefined;
        readonly progressPercent?: number | undefined;
        readonly errorMessage?: string | undefined;
        readonly helperPid?: number | undefined;
        readonly newAppPid?: number | undefined;
        readonly reopenAfterInstall?: boolean | undefined;
        readonly visibleProgress?: boolean | undefined;
      },
    ) => Effect.Effect<void>;
    /** Marks the session failed; keeps recovery surface open if visible, else clears. */
    readonly failSession: (errorMessage: string) => Effect.Effect<void>;
    /** Cancels and clears a session that aborted before commitment, replaying any queued activations. */
    readonly cancelSession: Effect.Effect<void>;
    /** Registers a callback to replay queued activations if an install session is cancelled/postponed. */
    readonly registerCancelReplay?: (
      replay: (activations: ReadonlyArray<PendingUpdateActivation>) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    /**
     * Completes an adopted target-version install session once usable (or at windowless backend
     * readiness). Strictly gated by matching adopted attempt & target version; never clears an
     * outgoing old-version install session or runs more than once.
     */
    readonly completeWorkspaceUsable: (input?: {
      readonly attemptId?: string | undefined;
      readonly windowless?: boolean | undefined;
    }) => Effect.Effect<boolean>;
    /** Records an incoming activation (Dock/Taskbar/file/URL/CLI) during an active install. */
    readonly recordActivation: (
      activation: Omit<PendingUpdateActivation, "receivedAt">,
      options?: { readonly revealProgress?: boolean },
    ) => Effect.Effect<boolean>;
    /** Early startup check: guards against opening old workspace or duplicating during install. */
    readonly coordinateLaunch: (
      initialActivations: ReadonlyArray<Omit<PendingUpdateActivation, "receivedAt">>,
    ) => Effect.Effect<LaunchCoordinationOutcome, never, Scope.Scope>;
    /** Drains queued activations recorded while an update was in flight, once new version is ready. */
    readonly drainPendingActivations: Effect.Effect<ReadonlyArray<PendingUpdateActivation>>;
    /** Returns the currently adopted quiet relaunch mode, if the user didn't explicitly activate. */
    readonly quietRelaunchMode: Effect.Effect<QuietRelaunchWindowMode | null>;
    /** Reveals the independent progress window if an install is active. */
    readonly revealProgressIfActive: Effect.Effect<boolean>;
    /** Only the outgoing version intercepts user input. The target handles opens normally. */
    readonly hasOutgoingSession: Effect.Effect<boolean>;
    /** Registers sleep/wake TTL extension handlers. */
    readonly registerPowerListeners: Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/scient/updateCoordination/DesktopUpdateCoordinator") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const electronTheme = yield* ElectronTheme.ElectronTheme;
  const electronShell = yield* ElectronShell.ElectronShell;
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const execPathOpt = yield* Effect.serviceOption(HostProcess.ExecutablePath);
  const hostEnvOpt = yield* Effect.serviceOption(HostProcess.Environment);
  const execPath = Option.getOrElse(execPathOpt, () => process.execPath);
  const hostEnv = Option.getOrElse(
    hostEnvOpt,
    () => ({}) as Readonly<Record<string, string | undefined>>,
  );

  const path = sessionFilePath(environment.baseDir);
  const progressWindowRef = yield* Ref.make(Option.none<Electron.BrowserWindow>());
  const progressPollFiberRef = yield* Ref.make(Option.none<Fiber.Fiber<void, never>>());
  const renderedUrlRef = yield* Ref.make("");
  const currentSessionRef = yield* Ref.make(Option.none<UpdateInstallSession>());
  const adoptedSessionRef = yield* Ref.make(Option.none<UpdateInstallSession>());
  const completedOnceRef = yield* Ref.make(false);
  const ackConfirmedVisibleRef = yield* Ref.make(false);
  const pendingToDrainRef = yield* Ref.make<ReadonlyArray<PendingUpdateActivation>>([]);
  const quietModeRef = yield* Ref.make<QuietRelaunchWindowMode | null>(null);
  const suspendedAtRef = yield* Ref.make(Option.none<number>());
  const cancelReplayRef = yield* Ref.make<
    ((activations: ReadonlyArray<PendingUpdateActivation>) => Effect.Effect<void>) | null
  >(null);

  const replayOrQueue = Effect.fn("desktop.updateCoordinator.replayOrQueue")(function* (
    drained: ReadonlyArray<PendingUpdateActivation>,
  ) {
    if (drained.length === 0) return;
    const replay = yield* Ref.get(cancelReplayRef);
    if (replay !== null) {
      yield* replay(drained).pipe(Effect.ignore);
    } else {
      yield* Ref.update(pendingToDrainRef, (existing) => [...existing, ...drained]);
    }
  });

  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);

  const closeProgressWindow = Effect.gen(function* () {
    const fiber = yield* Ref.getAndSet(progressPollFiberRef, Option.none());
    if (Option.isSome(fiber)) yield* Fiber.interrupt(fiber.value).pipe(Effect.ignore);
    const window = yield* Ref.getAndSet(progressWindowRef, Option.none());
    yield* Ref.set(renderedUrlRef, "");
    if (Option.isSome(window) && !window.value.isDestroyed()) {
      window.value.destroy();
    }
  });

  const renderProgress = Effect.fn("desktop.updateCoordinator.renderProgress")(function* (
    session: UpdateInstallSession,
  ) {
    const window = yield* Ref.get(progressWindowRef);
    if (Option.isNone(window) || window.value.isDestroyed()) return;
    const dark = yield* electronTheme.shouldUseDarkColors;
    const now = yield* Clock.currentTimeMillis;
    const url = buildUpdateProgressDataUrl(dark, session, now);
    if ((yield* Ref.getAndSet(renderedUrlRef, url)) === url) return;
    yield* Effect.promise(() => window.value.loadURL(url).catch(() => undefined));
  });

  const showProgressWindow = Effect.fn("desktop.updateCoordinator.showProgressWindow")(function* (
    session: UpdateInstallSession,
  ): Effect.fn.Return<boolean> {
    const existing = yield* Ref.get(progressWindowRef);
    if (Option.isSome(existing) && !existing.value.isDestroyed()) {
      yield* renderProgress(session);
      yield* electronWindow.reveal(existing.value).pipe(Effect.ignore);
      return true;
    }

    const dark = yield* electronTheme.shouldUseDarkColors;
    const win = yield* electronWindow
      .create(
        {
          width: 390,
          height: 230,
          resizable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          frame: false,
          center: true,
          show: false,
          alwaysOnTop: false,
          skipTaskbar: false,
          backgroundColor: dark ? "#141416" : "#ffffff",
          title: `Updating ${environment.displayName}`,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            javascript: false,
          },
        },
        { auxiliary: true },
      )
      .pipe(
        Effect.catch((error) =>
          logWarning("Could not create update progress window", { message: error.message }).pipe(
            Effect.as(null),
          ),
        ),
      );
    if (win === null) return false;

    const shownDeferred = yield* Deferred.make<boolean>();
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      if (url === `${ACTION_ORIGIN}/open-logs`) {
        runFork(electronShell.showItemInFolder(environment.logDir).pipe(Effect.ignore));
      } else if (url === `${ACTION_ORIGIN}/quit`) {
        runFork(electronApp.quit);
      } else if (url === `${ACTION_ORIGIN}/open-existing`) {
        runFork(
          Effect.gen(function* () {
            removeUpdateInstallSessionSync(path);
            yield* Ref.set(currentSessionRef, Option.none());
            yield* closeProgressWindow;
          }),
        );
      }
    });
    win.once("ready-to-show", () => {
      if (!win.isDestroyed()) {
        win.show();
        runFork(Deferred.succeed(shownDeferred, true));
      } else {
        runFork(Deferred.succeed(shownDeferred, false));
      }
    });
    win.once("show", () => {
      runFork(Deferred.succeed(shownDeferred, true));
    });
    win.once("closed", () => {
      runFork(Deferred.succeed(shownDeferred, false));
      runFork(
        Effect.gen(function* () {
          const fiber = yield* Ref.getAndSet(progressPollFiberRef, Option.none());
          if (Option.isSome(fiber)) yield* Fiber.interrupt(fiber.value).pipe(Effect.ignore);
          yield* Ref.set(progressWindowRef, Option.none());
          yield* Ref.set(renderedUrlRef, "");
        }),
      );
    });

    yield* Ref.set(progressWindowRef, Option.some(win));
    yield* renderProgress(session);

    // Wait briefly for actual ready-to-show/show confirmation before reporting visible ack.
    const confirmed = yield* Deferred.await(shownDeferred).pipe(
      Effect.timeoutOption(PROGRESS_SHOW_TIMEOUT),
      Effect.map((opt) =>
        Option.match(opt, {
          onNone: () => {
            if (!win.isDestroyed() && !win.isVisible()) {
              win.show();
            }
            return !win.isDestroyed() && win.isVisible();
          },
          onSome: (shown) => shown,
        }),
      ),
    );

    // Periodically refresh long-wait reassurance and sync cross-process stage changes.
    const poll = Effect.gen(function* () {
      const disk = readUpdateInstallSessionSync(path);
      const latest = disk ?? Option.getOrNull(yield* Ref.get(currentSessionRef));
      if (latest !== null) {
        yield* Ref.set(currentSessionRef, Option.some(latest));
        yield* renderProgress(latest);
      }
    }).pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.asVoid, Effect.forkDetach);
    const prev = yield* Ref.getAndSet(progressPollFiberRef, Option.some(yield* poll));
    if (Option.isSome(prev)) yield* Fiber.interrupt(prev.value).pipe(Effect.ignore);

    return confirmed;
  });

  const syncUi = Effect.fn("desktop.updateCoordinator.syncUi")(function* (
    session: UpdateInstallSession,
  ): Effect.fn.Return<boolean> {
    yield* Ref.set(currentSessionRef, Option.some(session));
    if (session.visibleProgress) {
      return yield* showProgressWindow(session);
    }
    yield* closeProgressWindow;
    return false;
  });

  const finishAdoption = Effect.fn("DesktopUpdateCoordinator.completeWorkspaceUsable")(
    function* (input?: {
      attemptId?: string | undefined;
      windowless?: boolean | undefined;
      timedOut?: boolean;
    }) {
      const adopted = Option.getOrNull(yield* Ref.get(adoptedSessionRef));
      if (adopted === null) {
        // Never clear an outgoing old-version install session or unrelated session on disk.
        return false;
      }
      if (adopted.targetVersion !== environment.appVersion) {
        return false;
      }
      if (input?.attemptId !== undefined && adopted.attemptId !== input.attemptId) {
        return false;
      }
      const alreadyCompleted = yield* Ref.getAndSet(completedOnceRef, true);
      if (alreadyCompleted) return false;

      let drained: ReadonlyArray<PendingUpdateActivation> = [];
      mutateUpdateInstallSessionSync(path, (disk) => {
        if (disk === null) return null;
        // Only remove the exact adopted target session; preserve any newer outgoing session.
        if (disk.attemptId === adopted.attemptId && disk.targetVersion === environment.appVersion) {
          drained = disk.pendingActivations;
          return null;
        }
        return disk;
      });
      yield* Ref.set(adoptedSessionRef, Option.none());
      yield* Ref.update(currentSessionRef, (cur) =>
        Option.isSome(cur) && cur.value.attemptId === adopted.attemptId ? Option.none() : cur,
      );
      yield* closeProgressWindow;
      yield* replayOrQueue(drained);
      if (input?.timedOut) {
        yield* logWarning("dismissed update progress without a workspace readiness report", {
          attemptId: adopted.attemptId,
        });
        return false;
      }
      yield* logInfo("update install session completed at usable workspace", {
        attemptId: adopted.attemptId,
        targetVersion: adopted.targetVersion,
        windowless: input?.windowless === true,
      });
      return true;
    },
  );

  return DesktopUpdateCoordinator.of({
    sessionPath: path,
    ackConfirmedVisible: Ref.get(ackConfirmedVisibleRef),
    beginSession: Effect.fn("DesktopUpdateCoordinator.beginSession")(function* (input) {
      const now = yield* Clock.currentTimeMillis;
      const session: UpdateInstallSession = {
        schemaVersion: 1,
        attemptId: input.attemptId,
        fromVersion: environment.appVersion,
        targetVersion: input.targetVersion,
        installMode: input.installMode,
        stage: "saving",
        reopenAfterInstall: input.reopenAfterInstall,
        explicitReopenRequested: input.installMode === "click" && input.reopenAfterInstall,
        visibleProgress: input.visibleProgress,
        preserveQuietRelaunch: input.preserveQuietRelaunch,
        ...(input.quietWindowMode !== undefined ? { quietWindowMode: input.quietWindowMode } : {}),
        startedAt: now,
        stageStartedAt: now,
        progressUpdatedAt: now,
        updatedAt: now,
        expiresAt: now + DESKTOP_UPDATE_SESSION_TTL_MS,
        ownerPid: process.pid,
        pendingActivations: [],
      };
      writeUpdateInstallSessionSync(path, session);
      const shown = yield* syncUi(session);
      yield* Ref.set(ackConfirmedVisibleRef, shown);
      yield* logInfo("update install session started", {
        attemptId: session.attemptId,
        targetVersion: session.targetVersion,
        installMode: session.installMode,
        visibleProgress: session.visibleProgress,
        ackConfirmedVisible: shown,
        reopenAfterInstall: session.reopenAfterInstall,
      });
      return session;
    }),
    updateStage: Effect.fn("DesktopUpdateCoordinator.updateStage")(function* (stage, extra) {
      const now = yield* Clock.currentTimeMillis;
      const fallback = Option.getOrNull(yield* Ref.get(currentSessionRef));
      const next = mutateUpdateInstallSessionSync(path, (disk) => {
        const base = disk ?? fallback;
        if (base === null) return null;
        return transitionSessionStage(base, stage, now, extra);
      });
      if (next === null) return;
      yield* syncUi(next);
    }),
    failSession: Effect.fn("DesktopUpdateCoordinator.failSession")(function* (errorMessage) {
      const now = yield* Clock.currentTimeMillis;
      const fallback = Option.getOrNull(yield* Ref.get(currentSessionRef));
      let drained: ReadonlyArray<PendingUpdateActivation> = [];
      const failed = mutateUpdateInstallSessionSync(path, (disk) => {
        const base = disk ?? fallback;
        if (base === null) return null;
        const next = transitionSessionStage(base, "failed", now, { errorMessage });
        drained = next.pendingActivations;
        return next.visibleProgress ? { ...next, pendingActivations: [] } : null;
      });
      if (failed !== null && failed.visibleProgress) {
        yield* syncUi(failed);
      } else {
        yield* Ref.set(currentSessionRef, Option.none());
        yield* closeProgressWindow;
      }
      yield* replayOrQueue(drained);
    }),
    cancelSession: Effect.gen(function* () {
      const ownedAttempt = Option.getOrNull(yield* Ref.get(currentSessionRef))?.attemptId;
      let drained: ReadonlyArray<PendingUpdateActivation> = [];
      mutateUpdateInstallSessionSync(path, (disk) => {
        if (disk === null) return null;
        if (ownedAttempt !== undefined && disk.attemptId !== ownedAttempt) {
          // Do not delete an unrelated newer session.
          return disk;
        }
        drained = disk.pendingActivations;
        return null;
      });
      yield* Ref.set(currentSessionRef, Option.none());
      yield* Ref.set(quietModeRef, null);
      yield* Ref.set(ackConfirmedVisibleRef, false);
      yield* closeProgressWindow;
      yield* replayOrQueue(drained);
    }),
    registerCancelReplay: Effect.fn("DesktopUpdateCoordinator.registerCancelReplay")(
      function* (replay) {
        yield* Ref.set(cancelReplayRef, replay);
      },
    ),
    completeWorkspaceUsable: finishAdoption,
    recordActivation: Effect.fn("DesktopUpdateCoordinator.recordActivation")(
      function* (activation, options) {
        const now = yield* Clock.currentTimeMillis;
        const fallback = Option.getOrNull(yield* Ref.get(currentSessionRef));
        const next = mutateUpdateInstallSessionSync(path, (disk) => {
          const base = disk ?? fallback;
          if (base === null || base.stage === "usable" || base.stage === "failed") {
            return disk;
          }
          return appendPendingActivation(base, { ...activation, receivedAt: now }, options);
        });
        if (next === null || next.stage === "usable" || next.stage === "failed") {
          return false;
        }
        yield* Ref.set(
          quietModeRef,
          next.preserveQuietRelaunch ? (next.quietWindowMode ?? null) : null,
        );
        yield* syncUi(next);
        return true;
      },
    ),
    coordinateLaunch: Effect.fn("DesktopUpdateCoordinator.coordinateLaunch")(
      function* (initialActivations) {
        const now = yield* Clock.currentTimeMillis;
        const disk = readUpdateInstallSessionSync(path);
        const decision = evaluateSessionLiveness({
          session: disk,
          now,
          runningVersion: environment.appVersion,
          currentPid: process.pid,
        });

        if (decision.kind === "inactive") {
          return { action: "continue" as const, adoptedSession: null };
        }

        if (decision.kind === "stale" || decision.kind === "superseded") {
          yield* logWarning("clearing stale or superseded update session at launch", {
            kind: decision.kind,
            reason: decision.kind === "stale" ? decision.reason : "superseded",
            fromVersion: decision.session.fromVersion,
            targetVersion: decision.session.targetVersion,
            runningVersion: environment.appVersion,
          });
          let recovered: ReadonlyArray<PendingUpdateActivation> = [];
          mutateUpdateInstallSessionSync(path, (current) => {
            if (current?.attemptId !== decision.session.attemptId) return current;
            recovered = current.pendingActivations;
            return null;
          });
          // Startup drains these once the file and URL handlers are ready.
          yield* Ref.set(pendingToDrainRef, recovered);
          return { action: "continue" as const, adoptedSession: null };
        }

        if (decision.kind === "active-old-version") {
          // Record activations atomically, ensure a detached native helper owns progress,
          // release the Electron single-instance lock immediately, and exit at once so we
          // never block the target launch or hold Windows file locks.
          const updated = mutateUpdateInstallSessionSync(path, (current) => {
            const base = current ?? decision.session;
            let next = base;
            for (const activation of initialActivations) {
              next = appendPendingActivation(
                next,
                { ...activation, receivedAt: now },
                { revealProgress: true },
              );
            }
            if (initialActivations.length === 0) {
              next = appendPendingActivation(
                next,
                { kind: "activate", source: "launch", receivedAt: now },
                { revealProgress: true },
              );
            }
            return next;
          });
          const effective = updated ?? decision.session;
          ensureDetachedNativeProgress({
            platform: environment.platform,
            isPackaged: environment.isPackaged,
            resourcesPath: environment.resourcesPath,
            execPath,
            envInstallDir: hostEnv.SCIENT_INSTALL_DIR,
            logDir: environment.logDir,
            sessionPath: path,
            session: effective,
            ownerWasShowingProgress: decision.session.visibleProgress,
          });
          yield* logInfo("explicit launch intercepted during active update install; handing off", {
            attemptId: effective.attemptId,
            targetVersion: effective.targetVersion,
            stage: effective.stage,
            pendingActivations: effective.pendingActivations.length,
          });
          yield* electronApp.releaseSingleInstanceLock ?? Effect.void;
          return { action: "wait-and-exit" as const, session: effective };
        }

        // active-new-version: atomically adopt the session AND consume queued activations ONCE.
        let capturedActivations: ReadonlyArray<PendingUpdateActivation> = [];
        const adopted = mutateUpdateInstallSessionSync(path, (current) => {
          const base = current ?? decision.session;
          let next = transitionSessionStage(base, "launching", now, {
            newAppPid: process.pid,
          });
          for (const activation of initialActivations) {
            next = appendPendingActivation(
              next,
              { ...activation, receivedAt: now },
              { revealProgress: true },
            );
          }
          capturedActivations = next.pendingActivations;
          return {
            ...next,
            pendingActivations: [],
          };
        });
        const effectiveAdopted = adopted ?? decision.session;
        yield* Ref.set(adoptedSessionRef, Option.some(effectiveAdopted));
        yield* Ref.set(completedOnceRef, false);
        yield* Ref.set(pendingToDrainRef, capturedActivations);
        yield* Ref.set(
          quietModeRef,
          effectiveAdopted.preserveQuietRelaunch
            ? (effectiveAdopted.quietWindowMode ?? "unfocused-background")
            : null,
        );
        yield* syncUi(effectiveAdopted);
        // A remote workspace may never send local readiness. Release only this attempt's
        // progress UI on timeout, without confirming health or pruning the previous version.
        yield* Effect.sleep("2 minutes").pipe(
          Effect.andThen(finishAdoption({ attemptId: effectiveAdopted.attemptId, timedOut: true })),
          Effect.forkScoped,
        );
        yield* logInfo("updated version adopted active install session", {
          attemptId: effectiveAdopted.attemptId,
          targetVersion: effectiveAdopted.targetVersion,
          preserveQuietRelaunch: effectiveAdopted.preserveQuietRelaunch,
          pendingActivations: capturedActivations.length,
        });
        return { action: "continue" as const, adoptedSession: effectiveAdopted };
      },
    ),
    drainPendingActivations: Ref.getAndSet(pendingToDrainRef, []),
    quietRelaunchMode: Ref.get(quietModeRef),
    revealProgressIfActive: Effect.gen(function* () {
      const current = Option.getOrNull(yield* Ref.get(currentSessionRef));
      if (current === null || current.stage === "usable") return false;
      yield* showProgressWindow(current);
      return true;
    }),
    hasOutgoingSession: Ref.get(currentSessionRef).pipe(
      Effect.map(
        (session) =>
          Option.isSome(session) &&
          session.value.targetVersion !== environment.appVersion &&
          session.value.stage !== "usable" &&
          session.value.stage !== "failed",
      ),
    ),
    registerPowerListeners: Effect.gen(function* () {
      yield* powerMonitor.onSimpleEvent("suspend", () => {
        runFork(
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) => Ref.set(suspendedAtRef, Option.some(now))),
          ),
        );
      });
      yield* powerMonitor.onSimpleEvent("resume", () => {
        runFork(
          Effect.gen(function* () {
            const suspendedAt = yield* Ref.getAndSet(suspendedAtRef, Option.none());
            const now = yield* Clock.currentTimeMillis;
            const sleepMs = Option.isSome(suspendedAt) ? Math.max(0, now - suspendedAt.value) : 0;
            const extended = mutateUpdateInstallSessionSync(path, (disk) => {
              if (disk === null || disk.stage === "usable" || disk.stage === "failed") {
                return disk;
              }
              return extendSessionForSleep(disk, sleepMs, now);
            });
            if (extended === null || extended.stage === "usable" || extended.stage === "failed") {
              return;
            }
            yield* Ref.set(currentSessionRef, Option.some(extended));
            yield* logInfo("extended active update session deadline after system sleep", {
              attemptId: extended.attemptId,
              sleepMs,
            });
          }),
        );
      });
    }),
  });
});

export const layer = Layer.effect(DesktopUpdateCoordinator, make);

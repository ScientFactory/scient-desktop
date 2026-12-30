// SCIENT-OWNED: independent Electron update progress window & cross-process launch coordinator.
// Shows immediate visible progress (<100ms) on explicit restarts, watches session updates across
// processes, handles repeated clicks/files/links/sleep safely, and hands off cleanly to usable workspace.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import type * as Electron from "electron";

import { escapeHtml, renderHtml } from "../../DesktopHtml.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../../app/DesktopObservability.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronTheme from "../../electron/ElectronTheme.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import {
  appendPendingActivation,
  DESKTOP_UPDATE_SESSION_TTL_MS,
  describeUpdateProgressStage,
  evaluateSessionLiveness,
  extendSessionForSleep,
  readUpdateInstallSessionSync,
  removeUpdateInstallSessionSync,
  sessionFilePath,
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
    /** Cancels and clears a session that aborted before commitment (e.g. postpone/veto). */
    readonly cancelSession: Effect.Effect<void>;
    /** Marks the workspace usable, closes the progress surface, and clears the session. */
    readonly completeWorkspaceUsable: Effect.Effect<void>;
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
    /** True when this process currently owns or adopted an active update install session. */
    readonly hasActiveSession: Effect.Effect<boolean>;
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

  const path = sessionFilePath(environment.baseDir);
  const progressWindowRef = yield* Ref.make(Option.none<Electron.BrowserWindow>());
  const progressPollFiberRef = yield* Ref.make(Option.none<Fiber.Fiber<void, never>>());
  const renderedUrlRef = yield* Ref.make("");
  const currentSessionRef = yield* Ref.make(Option.none<UpdateInstallSession>());
  const pendingToDrainRef = yield* Ref.make<ReadonlyArray<PendingUpdateActivation>>([]);
  const quietModeRef = yield* Ref.make<QuietRelaunchWindowMode | null>(null);
  const suspendedAtRef = yield* Ref.make(Option.none<number>());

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
  ) {
    const existing = yield* Ref.get(progressWindowRef);
    if (Option.isSome(existing) && !existing.value.isDestroyed()) {
      yield* renderProgress(session);
      yield* electronWindow.reveal(existing.value).pipe(Effect.ignore);
      return;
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
    if (win === null) return;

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
      if (!win.isDestroyed()) win.show();
    });
    win.once("closed", () => {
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

    // Periodically refresh long-wait reassurance and sync cross-process stage changes.
    const poll = Effect.gen(function* () {
      const disk = readUpdateInstallSessionSync(path);
      const latest = disk ?? Option.getOrNull(yield* Ref.get(currentSessionRef));
      if (latest !== null) {
        yield* renderProgress(latest);
      }
    }).pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.asVoid, Effect.forkDetach);
    const prev = yield* Ref.getAndSet(progressPollFiberRef, Option.some(yield* poll));
    if (Option.isSome(prev)) yield* Fiber.interrupt(prev.value).pipe(Effect.ignore);
  });

  const persistAndSync = Effect.fn("desktop.updateCoordinator.persistAndSync")(function* (
    session: UpdateInstallSession,
  ) {
    writeUpdateInstallSessionSync(path, session);
    yield* Ref.set(currentSessionRef, Option.some(session));
    if (session.visibleProgress) {
      yield* showProgressWindow(session);
    } else {
      yield* closeProgressWindow;
    }
  });

  return DesktopUpdateCoordinator.of({
    sessionPath: path,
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
        visibleProgress: input.visibleProgress,
        preserveQuietRelaunch: input.preserveQuietRelaunch,
        ...(input.quietWindowMode !== undefined ? { quietWindowMode: input.quietWindowMode } : {}),
        startedAt: now,
        stageStartedAt: now,
        updatedAt: now,
        expiresAt: now + DESKTOP_UPDATE_SESSION_TTL_MS,
        ownerPid: process.pid,
        pendingActivations: [],
      };
      yield* persistAndSync(session);
      yield* logInfo("update install session started", {
        attemptId: session.attemptId,
        targetVersion: session.targetVersion,
        installMode: session.installMode,
        visibleProgress: session.visibleProgress,
        reopenAfterInstall: session.reopenAfterInstall,
      });
      return session;
    }),
    updateStage: Effect.fn("DesktopUpdateCoordinator.updateStage")(function* (stage, extra) {
      const disk = readUpdateInstallSessionSync(path);
      const current = disk ?? Option.getOrNull(yield* Ref.get(currentSessionRef));
      if (current === null) return;
      const now = yield* Clock.currentTimeMillis;
      const next = transitionSessionStage(current, stage, now, extra);
      yield* persistAndSync(next);
    }),
    failSession: Effect.fn("DesktopUpdateCoordinator.failSession")(function* (errorMessage) {
      const disk = readUpdateInstallSessionSync(path);
      const current = disk ?? Option.getOrNull(yield* Ref.get(currentSessionRef));
      if (current === null) return;
      const now = yield* Clock.currentTimeMillis;
      const failed = transitionSessionStage(current, "failed", now, { errorMessage });
      if (failed.visibleProgress) {
        yield* persistAndSync(failed);
      } else {
        removeUpdateInstallSessionSync(path);
        yield* Ref.set(currentSessionRef, Option.none());
        yield* closeProgressWindow;
      }
    }),
    cancelSession: Effect.gen(function* () {
      removeUpdateInstallSessionSync(path);
      yield* Ref.set(currentSessionRef, Option.none());
      yield* Ref.set(quietModeRef, null);
      yield* closeProgressWindow;
    }),
    completeWorkspaceUsable: Effect.gen(function* () {
      const current = Option.getOrNull(yield* Ref.get(currentSessionRef));
      if (current !== null) {
        yield* logInfo("update install session completed at usable workspace", {
          attemptId: current.attemptId,
          targetVersion: current.targetVersion,
        });
      }
      removeUpdateInstallSessionSync(path);
      yield* Ref.set(currentSessionRef, Option.none());
      yield* closeProgressWindow;
    }),
    recordActivation: Effect.fn("DesktopUpdateCoordinator.recordActivation")(
      function* (activation, options) {
        const disk = readUpdateInstallSessionSync(path);
        const current = disk ?? Option.getOrNull(yield* Ref.get(currentSessionRef));
        if (current === null || current.stage === "usable" || current.stage === "failed") {
          return false;
        }
        const now = yield* Clock.currentTimeMillis;
        const next = appendPendingActivation(current, { ...activation, receivedAt: now }, options);
        yield* Ref.set(
          quietModeRef,
          next.preserveQuietRelaunch ? (next.quietWindowMode ?? null) : null,
        );
        yield* persistAndSync(next);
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
          removeUpdateInstallSessionSync(path);
          return { action: "continue" as const, adoptedSession: null };
        }

        if (decision.kind === "active-old-version") {
          // Explicit reopen while an update is actively installing (including during a silent Quit
          // install!): NEVER open the old workspace or duplicate launches. Queue activations, flip
          // reopenAfterInstall + visibleProgress, show progress, wait briefly for target launch, exit.
          let updated = decision.session;
          for (const activation of initialActivations) {
            updated = appendPendingActivation(
              updated,
              { ...activation, receivedAt: now },
              { revealProgress: true },
            );
          }
          if (initialActivations.length === 0) {
            updated = appendPendingActivation(
              updated,
              { kind: "activate", source: "launch", receivedAt: now },
              { revealProgress: true },
            );
          }
          yield* persistAndSync(updated);
          yield* logInfo("explicit launch intercepted during active update install", {
            attemptId: updated.attemptId,
            targetVersion: updated.targetVersion,
            stage: updated.stage,
            pendingActivations: updated.pendingActivations.length,
          });
          // Keep progress visible while waiting for the helper/installer to launch targetVersion
          // or finish/fail; never fall through to old workspace!
          const waitStarted = yield* Clock.currentTimeMillis;
          while ((yield* Clock.currentTimeMillis) - waitStarted < 120_000) {
            yield* Effect.sleep("250 millis");
            const latest = readUpdateInstallSessionSync(path);
            if (latest === null || latest.stage === "usable" || latest.stage === "failed") break;
            if (latest.newAppPid !== undefined && latest.newAppPid !== process.pid) break;
            yield* renderProgress(latest);
          }
          yield* closeProgressWindow;
          return { action: "wait-and-exit" as const, session: updated };
        }

        // active-new-version: adopt the session, queue pending activations to drain once ready,
        // and keep progress visible through starting-backend -> restoring-workspace -> usable.
        let adopted = transitionSessionStage(decision.session, "launching", now, {
          newAppPid: process.pid,
        });
        for (const activation of initialActivations) {
          adopted = appendPendingActivation(
            adopted,
            { ...activation, receivedAt: now },
            { revealProgress: true },
          );
        }
        yield* Ref.set(pendingToDrainRef, adopted.pendingActivations);
        yield* Ref.set(
          quietModeRef,
          adopted.preserveQuietRelaunch
            ? (adopted.quietWindowMode ?? "unfocused-background")
            : null,
        );
        yield* persistAndSync(adopted);
        yield* logInfo("updated version adopted active install session", {
          attemptId: adopted.attemptId,
          targetVersion: adopted.targetVersion,
          preserveQuietRelaunch: adopted.preserveQuietRelaunch,
          pendingActivations: adopted.pendingActivations.length,
        });
        return { action: "continue" as const, adoptedSession: adopted };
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
    hasActiveSession: Ref.get(currentSessionRef).pipe(
      Effect.map(
        (session) =>
          Option.isSome(session) &&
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
            const current =
              readUpdateInstallSessionSync(path) ??
              Option.getOrNull(yield* Ref.get(currentSessionRef));
            if (current === null || current.stage === "usable" || current.stage === "failed")
              return;
            const extended = extendSessionForSleep(current, sleepMs, now);
            writeUpdateInstallSessionSync(path, extended);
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

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import type * as Electron from "electron";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { stopChildProcessesBeforeExit, stopZygotesBeforeExit } from "./DesktopExitChildren.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
// SCIENT-FORK:START — Scient keeps running in the background.
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import type * as DesktopBackgroundDefault from "../scient/backgroundRunning/DesktopBackgroundDefault.ts";
import * as DesktopBackgroundFacts from "../scient/backgroundRunning/DesktopBackgroundFacts.ts";
import { backgroundRunningInEffect } from "../scient/backgroundRunning/backgroundRunningInEffect.ts";

/** Background-running analytics, when the app provides them. */
const recordBackground = (
  record: (facts: DesktopBackgroundFacts.DesktopBackgroundFacts["Service"]) => Effect.Effect<void>,
) =>
  Effect.serviceOption(DesktopBackgroundFacts.DesktopBackgroundFacts).pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: record })),
  );
// SCIENT-FORK:END
// SCIENT-FORK:START — quitting stops running work, so it asks first.
import { announceQuit } from "../scient/quitGuard/announceQuit.ts";
import { confirmQuitStopsRunningWork } from "../scient/quitGuard/quitGuard.ts";
import * as DesktopUpdateCoordinator from "../scient/updateCoordination/DesktopUpdateCoordinator.ts";
// SCIENT-FORK:END

export class DesktopLifecycleRelaunchError extends Schema.TaggedError<DesktopLifecycleRelaunchError>()(
  "DesktopLifecycleRelaunchError",
  {
    reason: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop relaunch failed for reason "${this.reason}".`;
  }
}

export type DesktopLifecycleRuntimeServices =
  | DesktopEnvironment.DesktopEnvironment
  | DesktopShutdown.DesktopShutdown
  | DesktopState.DesktopState
  | DesktopWindow.DesktopWindow
  | ElectronApp.ElectronApp
  | ElectronTheme.ElectronTheme
  | ElectronWindow.ElectronWindow; // SCIENT-FORK: a relaunch tells the app windows.

type DesktopLifecycleRegistrationServices =
  | DesktopLifecycleRuntimeServices
  // SCIENT-FORK: Scient keeps running in the background.
  | DesktopAppSettings.DesktopAppSettings
  | DesktopBackgroundDefault.DesktopBackgroundDefault;

/**
 * @effect-expect-leaking DesktopAppSettings | DesktopBackgroundDefault | DesktopEnvironment | DesktopShutdown | DesktopState | DesktopWindow | ElectronApp | ElectronTheme | ElectronWindow
 */
export class DesktopLifecycle extends Context.Service<
  DesktopLifecycle,
  {
    readonly relaunch: (
      reason: string,
      channelSwitch?: {
        readonly execPath: string;
        /** Shown before exiting when the switch cannot finish; the user reopens the target. */
        readonly reportFailure: Effect.Effect<void>;
      },
    ) => Effect.Effect<void, never, DesktopLifecycleRuntimeServices>;
    readonly register: (
      isInstallActive: Effect.Effect<boolean>,
    ) => Effect.Effect<void, never, Scope.Scope | DesktopLifecycleRegistrationServices>;
    readonly takeOverSignals: Effect.Effect<void, never, DesktopLifecycleRegistrationServices>;
  }
>()("@t3tools/desktop/app/DesktopLifecycle") {}

const { logInfo: logLifecycleInfo, logError: logLifecycleError } =
  makeComponentLogger("desktop-lifecycle");

function addScopedListener<Args extends ReadonlyArray<unknown>>(
  target: unknown,
  eventName: string,
  listener: (...args: Args) => void,
  options: { readonly prepend?: boolean } = {},
): Effect.Effect<void, never, Scope.Scope> {
  const eventTarget = target as {
    on: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
    prependListener: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
    removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
  };
  const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
  return Effect.acquireRelease(
    Effect.sync(() => {
      if (options.prepend) eventTarget.prependListener(eventName, untypedListener);
      else eventTarget.on(eventName, untypedListener);
    }),
    () =>
      Effect.sync(() => {
        eventTarget.removeListener(eventName, untypedListener);
      }),
  ).pipe(Effect.asVoid);
}

const requestDesktopShutdownAndWait = Effect.fn("desktop.lifecycle.requestShutdownAndWait")(
  function* (
    // SCIENT-FORK: ElectronWindow, to tell the app windows first.
    afterBoundsFlush: Effect.Effect<void, never, ElectronWindow.ElectronWindow> = Effect.void,
  ): Effect.fn.Return<
    void,
    never,
    DesktopShutdown.DesktopShutdown | DesktopWindow.DesktopWindow | ElectronWindow.ElectronWindow
  > {
    const shutdown = yield* DesktopShutdown.DesktopShutdown;
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    yield* desktopWindow.flushMainWindowBounds;
    yield* afterBoundsFlush;
    yield* shutdown.request;
    yield* shutdown.awaitComplete;
  },
);

interface QuitState {
  // SCIENT-FORK: "asking" while Quit checks for running work and asks the person.
  phase: "running" | "asking" | "waiting" | "allowed";
  waitingSinceNanos: bigint;
}

// Longer than a backend's stop budget (SIGTERM, 5s grace, SIGKILL, 1s wait),
// so a double Cmd-Q at the start of a normal quit cannot cut the backend stop
// short and orphan it.
const SHUTDOWN_STALL_THRESHOLD = Duration.seconds(10);

const startWaitingForShutdown = Effect.fn("desktop.lifecycle.startWaitingForShutdown")(function* (
  quit: QuitState,
) {
  quit.phase = "waiting";
  quit.waitingSinceNanos = yield* Clock.monotonicTimeNanos;
});

// While a quit waits on shutdown, `quitting` makes activation open nothing. If
// that shutdown stalls, a repeated Quit or SIGTERM is the user's only way out
// short of SIGKILL.
const exitIfShutdownStalled = Effect.fn("desktop.lifecycle.exitIfShutdownStalled")(function* (
  quit: QuitState,
  source: string,
) {
  const pendingMs = Number(
    ((yield* Clock.monotonicTimeNanos) - quit.waitingSinceNanos) / 1_000_000n,
  );
  if (pendingMs < Duration.toMillis(SHUTDOWN_STALL_THRESHOLD)) {
    yield* logLifecycleInfo("quit already in progress", { source, pendingMs });
    return;
  }
  yield* logLifecycleError("desktop shutdown stalled; exiting without it", { source, pendingMs });
  const electronApp = yield* ElectronApp.ElectronApp;
  yield* electronApp.exit(0);
});

const destroyWindowsBeforeShutdown = (electronWindow: ElectronWindow.ElectronWindow["Service"]) =>
  // SCIENT-FORK:START — tell workbooks before Electron destroys their windows.
  announceQuit.pipe(
    Effect.andThen(electronWindow.destroyAll),
    // SCIENT-FORK:END
    Effect.catchCause((cause) =>
      logLifecycleError("failed to destroy windows before shutdown", { cause }),
    ),
  );

function handleBeforeQuit(
  event: Electron.Event,
  runEffect: <A, E>(
    effect: Effect.Effect<A, E, DesktopLifecycleRegistrationServices>,
  ) => Promise<A>,
  quit: QuitState,
  isInstallActive: () => boolean,
): void {
  if (quit.phase === "allowed") {
    void runEffect(
      Effect.gen(function* () {
        const state = yield* DesktopState.DesktopState;
        yield* Ref.set(state.quitting, true);
        yield* logLifecycleInfo("before-quit received");
      }).pipe(Effect.withSpan("desktop.lifecycle.beforeQuit")),
    );
    return;
  }

  event.preventDefault();
  if (quit.phase === "waiting") {
    void runEffect(exitIfShutdownStalled(quit, "before-quit"));
    return;
  }
  if (isInstallActive()) {
    void runEffect(
      logLifecycleInfo("ignoring before-quit while update install is active").pipe(
        Effect.withSpan("desktop.lifecycle.beforeQuit"),
      ),
    );
    return;
  }
  // SCIENT-FORK:START — quitting stops running work, so it asks first; a quit already under way does not.
  if (quit.phase === "asking") {
    // A repeated Quit is ignored, so a tray choice it made must not carry over to a later Quit.
    void runEffect(recordBackground((facts) => facts.quitIgnored));
    return;
  }
  quit.phase = "asking";
  void runEffect(
    Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      const onQuit = yield* Ref.get(state.updateOnQuit);
      // An idle save can already hold the quit lock. Skip just the initial work prompt:
      // taking over that save can still require confirmation about new work or unsaved edits.
      const alreadyQuitting = yield* Ref.get(state.quitting);
      // Only running with no window needs the count read at Quit; otherwise the app reports it.
      const source = (yield* backgroundRunningInEffect) ? "read" : "reported";
      // The windowless period as Quit began: a window shown during the check must not hide it.
      const facts = yield* Effect.serviceOption(DesktopBackgroundFacts.DesktopBackgroundFacts);
      const snapshot = Option.isSome(facts) ? yield* facts.value.quitStarted : undefined;
      let prompt = alreadyQuitting
        ? ("none" as const)
        : yield* Effect.promise(() => confirmQuitStopsRunningWork(source));
      let decision =
        prompt === "cancelled" ? ("cancel" as const) : yield* onQuit(prompt === "confirmed");
      if (decision === "confirm") {
        prompt = yield* Effect.promise(() => confirmQuitStopsRunningWork("update"));
        decision = prompt === "confirmed" ? yield* onQuit(true) : "cancel";
      }
      if (decision === "unsaved") {
        // Never discard edits based on permission to stop jobs alone.
        const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
        prompt = yield* Effect.promise(() => confirmQuitStopsRunningWork("unsaved", platform));
        decision = prompt === "confirmed" ? "proceed" : "cancel";
      }
      if (Option.isSome(facts) && snapshot && (!alreadyQuitting || prompt !== "none"))
        yield* facts.value.quitDecided(snapshot, prompt);
      return decision;
    }),
  ).then(
    (proceed) => {
      // A native installer owns the next quit. Never undo its synchronous "allowed" transition.
      if (proceed === "handled" || quit.phase === "allowed") return;
      if (proceed === "proceed") {
        shutDownForQuit(runEffect, quit);
        return;
      }
      quit.phase = "running";
      void runEffect(reopenAfterCancelledQuit);
    },
    () => {
      quit.phase = "running";
    },
  );
}

// With no window, no tray and no Dock icon, a cancelled Quit would leave Scient running unreachable.
// While the primary backend is not ready, activation opens nothing yet, so the connecting splash
// shows at once and the main window follows when the backend is ready, as at a normal start.
const reopenAfterCancelledQuit = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const state = yield* DesktopState.DesktopState;
  if (environment.platform === "darwin" || (yield* Ref.get(state.background))) return;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  if (Option.isSome(yield* electronWindow.currentMainOrFirst)) return;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  yield* desktopWindow.activate;
  if (Option.isNone(yield* electronWindow.currentMainOrFirst)) {
    yield* desktopWindow.showConnectingSplash;
    yield* recordBackground((facts) => facts.splashFallback);
  }
}).pipe(Effect.ignoreCause({ log: true }), Effect.withSpan("desktop.lifecycle.quitCancelled"));

function shutDownForQuit(
  runEffect: <A, E>(
    effect: Effect.Effect<A, E, DesktopLifecycleRegistrationServices>,
  ) => Promise<A>,
  quit: QuitState,
): void {
  // SCIENT-FORK:END
  void runEffect(
    Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      const electronWindow = yield* ElectronWindow.ElectronWindow;
      yield* startWaitingForShutdown(quit);
      const wasQuitting = yield* Ref.getAndSet(state.quitting, true);
      if (!wasQuitting) yield* Ref.set(state.quitClosedWindows, true);
      yield* logLifecycleInfo("before-quit received");
      yield* requestDesktopShutdownAndWait(destroyWindowsBeforeShutdown(electronWindow));
    }).pipe(Effect.withSpan("desktop.lifecycle.beforeQuit")),
  ).finally(() => {
    quit.phase = "allowed";
    void runEffect(
      Effect.gen(function* () {
        const electronApp = yield* ElectronApp.ElectronApp;
        yield* electronApp.quit;
      }).pipe(Effect.withSpan("desktop.lifecycle.quitAfterShutdown")),
    );
  });
}

type ProcessSignal = "SIGINT" | "SIGTERM";
type SignalHandler = (signal: ProcessSignal) => void;

function quitFromSignal(
  signal: ProcessSignal,
  runEffect: <A, E>(
    effect: Effect.Effect<A, E, DesktopLifecycleRegistrationServices>,
  ) => Promise<A>,
  quit: QuitState,
): void {
  if (quit.phase === "waiting") {
    void runEffect(exitIfShutdownStalled(quit, signal));
    return;
  }
  if (quit.phase === "allowed") {
    return;
  }
  void runEffect(
    Effect.gen(function* () {
      yield* Effect.annotateCurrentSpan({ signal });
      const electronApp = yield* ElectronApp.ElectronApp;
      const electronWindow = yield* ElectronWindow.ElectronWindow;
      const state = yield* DesktopState.DesktopState;
      const wasQuitting = yield* Ref.getAndSet(state.quitting, true);
      if (wasQuitting) return;
      yield* startWaitingForShutdown(quit);
      yield* Ref.set(state.quitClosedWindows, true);
      yield* logLifecycleInfo("process signal received", { signal });
      yield* requestDesktopShutdownAndWait(destroyWindowsBeforeShutdown(electronWindow)).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            quit.phase = "allowed";
            yield* electronApp.quit;
          }),
        ),
      );
    }).pipe(Effect.withSpan("desktop.lifecycle.processSignal")),
  );
}

function reinstallProcessSignalListeners(signal: ProcessSignal): void {
  const listeners = process.rawListeners(signal);
  if (listeners.length === 0) return;
  process.removeAllListeners(signal);
  for (const listener of listeners) {
    process.on(signal, listener as (...args: Array<unknown>) => void);
  }
}

/**
 * NodeRuntime.runMain, except that `takeOverSignals` can redirect later signals from interrupting
 * the main fiber. The listeners stay until that fiber ends, after the backends have stopped.
 */
export function makeRunMain(options?: { readonly exit?: (code: number) => void }) {
  const exitProcess = options?.exit ?? ((code: number) => process.exit(code));
  let signalHandler: SignalHandler | undefined;

  const takeOverSignals = (handler: SignalHandler): void => {
    signalHandler = handler;
  };

  const runMain = Runtime.makeRunMain(({ fiber, teardown }) => {
    let receivedSignal = false;
    const onSignal = (signal: ProcessSignal) => {
      if (!receivedSignal && signalHandler !== undefined) {
        signalHandler(signal);
        return;
      }
      receivedSignal = true;
      fiber.interruptUnsafe(fiber.id);
    };
    const onSigint = () => onSignal("SIGINT");
    const onSigterm = () => onSignal("SIGTERM");

    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);

    fiber.addObserver((exit) => {
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      teardown(exit, (code) => {
        if (receivedSignal || code !== 0) {
          exitProcess(code);
        }
      });
    });
  });

  return { runMain, takeOverSignals } as const;
}

const make = (
  quit: QuitState,
  onSignalTakeover: (handler: SignalHandler) => void,
): DesktopLifecycle["Service"] => ({
  relaunch: Effect.fn("desktop.lifecycle.relaunch")(function* (reason, channelSwitch) {
    const electronApp = yield* ElectronApp.ElectronApp;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const state = yield* DesktopState.DesktopState;
    yield* logLifecycleInfo("desktop relaunch requested", { reason });
    yield* Effect.gen(function* () {
      yield* Effect.yieldNow;
      if (!channelSwitch && quit.phase === "running") yield* startWaitingForShutdown(quit);
      yield* Ref.set(state.quitting, true);
      const shutdown = requestDesktopShutdownAndWait();
      yield* channelSwitch ? shutdown.pipe(Effect.timeout(SHUTDOWN_STALL_THRESHOLD)) : shutdown;
      if (environment.isDevelopment && !channelSwitch) {
        yield* announceQuit; // SCIENT-FORK: exiting tells the pages nothing either.
        yield* electronApp.exit(75);
        return;
      }
      // Startup already acted on the app link that launched it; passing it on replays it.
      const appLinkPrefix = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}:`;
      const args = yield* HostProcess.Arguments;
      yield* electronApp.relaunch({
        execPath: channelSwitch?.execPath ?? (yield* HostProcess.ExecutablePath),
        args: channelSwitch
          ? []
          : args.slice(1).filter((arg) => !arg.toLowerCase().startsWith(appLinkPrefix)),
      });
      yield* announceQuit; // SCIENT-FORK
      yield* electronApp.exit(0);
    }).pipe(
      Effect.catchCause((cause) => {
        const error = new DesktopLifecycleRelaunchError({ reason, cause });
        const logged = logLifecycleError(error.message, { error });
        if (!channelSwitch) return logged;
        // Teardown may already have stopped the backend. Release the profile even if the dialog fails.
        return logged.pipe(
          Effect.andThen(channelSwitch.reportFailure),
          Effect.ensuring(electronApp.exit(1)),
        );
      }),
      Effect.forkDetach,
      Effect.asVoid,
    );
  }),
  register: Effect.fn("desktop.lifecycle.register")(function* (isInstallActive) {
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const electronApp = yield* ElectronApp.ElectronApp;
    const electronTheme = yield* ElectronTheme.ElectronTheme;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const context = yield* Effect.context<DesktopLifecycleRegistrationServices>();
    const runEffect = Effect.runPromiseWith(context);
    yield* electronTheme.onUpdated(() => {
      void runEffect(
        desktopWindow.syncAppearance.pipe(Effect.withSpan("desktop.lifecycle.themeUpdated")),
      );
    });
    yield* electronApp.onBeforeQuitForUpdate(() => {
      // Electron's updater owns the remaining quit/install/relaunch sequence.
      // Cancelling the following app "before-quit" event breaks that sequence,
      // most visibly on macOS where the native updater performs the relaunch.
      quit.phase = "allowed";
      // SCIENT-FORK:START — native handoff has succeeded. Until this event the installer
      // can still fail synchronously and the running app must keep its profile lock.
      if (environment.platform === "darwin" || environment.platform === "win32") {
        Effect.runSyncWith(context)(electronApp.releaseSingleInstanceLock ?? Effect.void);
      }
      // SCIENT-FORK:END
      // The updater's quit closes the windows too and waits for them. destroyAll
      // ends that wait when a page does not answer.
      void runEffect(
        electronWindow.destroyAll.pipe(
          Effect.andThen(logLifecycleInfo("allowing updater-controlled quit")),
          Effect.catchCause((cause) =>
            logLifecycleError("failed to destroy windows before updater quit", { cause }),
          ),
          Effect.withSpan("desktop.lifecycle.beforeQuitForUpdate"),
        ),
      );
    });
    yield* electronApp.on("before-quit", (event: Electron.Event) => {
      // Linux runs dpkg asynchronously. On macOS and Windows, hold-to-quit has already hidden the windows.
      handleBeforeQuit(
        event,
        runEffect,
        quit,
        () => environment.platform === "linux" && Effect.runSyncWith(context)(isInstallActive),
      );
    });
    yield* electronApp.on("activate", () => {
      void runEffect(
        Effect.gen(function* () {
          const state = yield* DesktopState.DesktopState;
          // SCIENT-FORK:START — during an active update install, never open the old workspace;
          // record the activation and show progress instead.
          const coordinator = yield* Effect.serviceOption(
            DesktopUpdateCoordinator.DesktopUpdateCoordinator,
          );
          if (Option.isSome(coordinator) && (yield* coordinator.value.hasOutgoingSession)) {
            yield* coordinator.value.recordActivation(
              { kind: "activate", source: "dock" },
              { revealProgress: true },
            );
            return;
          }
          // SCIENT-FORK:END
          if (yield* Ref.get(state.quitting)) return;
          // SCIENT-FORK: the Dock icon, or opening Scient again on macOS.
          yield* desktopWindow.activate.pipe(
            Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "dock"),
          );
        }).pipe(Effect.withSpan("desktop.lifecycle.activate")),
      );
    });
    yield* electronApp.on("window-all-closed", () => {
      void runEffect(
        Effect.gen(function* () {
          const app = yield* ElectronApp.ElectronApp;
          const state = yield* DesktopState.DesktopState;
          if (yield* Ref.get(state.quitting)) return;
          // SCIENT-FORK:START — Scient keeps running in the background with no window.
          // The Dock always offers a way back. Elsewhere, a failed tray setup or
          // a missing Linux host must let the last close reach Quit.
          if (
            (environment.platform === "darwin" || (yield* Ref.get(state.closeToTray))) &&
            (yield* backgroundRunningInEffect)
          ) {
            yield* Ref.set(state.background, true);
            yield* recordBackground((facts) => facts.windowlessStarted);
            return;
          }
          // SCIENT-FORK:END
          if (environment.platform !== "darwin") {
            yield* app.quit;
          }
        }).pipe(Effect.withSpan("desktop.lifecycle.windowAllClosed")),
      );
    });

    // Electron can exit without before-quit, e.g. when the X11/Wayland connection drops.
    // Children (the backend too) get SIGTERM while main still holds an AppImage mount open.
    // Prepended so the record is buffered before the trace sink's own exit flush runs.
    yield* addScopedListener(
      process,
      "exit",
      (exitCode: number) => {
        Effect.runSyncWith(context)(
          Effect.gen(function* () {
            const shutdown = yield* DesktopShutdown.DesktopShutdown;
            // "allowed" without a finished shutdown is the updater's quit; its relaunched app is a child.
            if (quit.phase === "allowed" || (yield* shutdown.isComplete)) return;
            const attributes = { exitCode, quitPhase: quit.phase };
            yield* Effect.gen(function* () {
              yield* logLifecycleError(
                "desktop main process exiting before shutdown completed",
                attributes,
              );
              if (environment.platform !== "linux") return;
              const killed = stopChildProcessesBeforeExit(process.pid);
              yield* Effect.annotateCurrentSpan({ killedChildPids: killed });
            }).pipe(Effect.withSpan("desktop.lifecycle.exit", { attributes }));
          }),
        );
      },
      { prepend: true },
    );

    if (environment.platform !== "win32") {
      // Electron replaces libuv's POSIX signal handlers during startup; re-adding from 0 reclaims them.
      yield* Effect.forkScoped(
        electronApp.whenReady.pipe(
          Effect.andThen(
            Effect.sync(() => {
              reinstallProcessSignalListeners("SIGINT");
              reinstallProcessSignalListeners("SIGTERM");
            }),
          ),
          Effect.ignore,
        ),
        { startImmediately: true },
      );
    }

    // Unscoped: the app scope closes before Electron exits, and every exit path must run this.
    if (environment.platform === "linux" && Option.isSome(environment.appImagePath)) {
      yield* Effect.sync(() => {
        process.once("exit", () => stopZygotesBeforeExit(process.pid));
      });
    }
  }),
  takeOverSignals: Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    if (environment.platform === "win32") return;
    const context = yield* Effect.context<DesktopLifecycleRegistrationServices>();
    const runEffect = Effect.runPromiseWith(context);
    yield* Effect.sync(() => {
      onSignalTakeover((signal) => quitFromSignal(signal, runEffect, quit));
    });
  }).pipe(Effect.withSpan("desktop.lifecycle.takeOverSignals")),
});

export const layer = (onSignalTakeover: (handler: SignalHandler) => void) =>
  Layer.sync(DesktopLifecycle, () =>
    make({ phase: "running", waitingSinceNanos: 0n }, onSignalTakeover),
  );

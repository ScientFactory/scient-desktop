// SCIENT-OWNED: tracks app-level foreground/background state, away duration on foreground return,
// and continuous Scient inactivity in background across all app windows and system sleep/lock.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import {
  UPDATE_FOREGROUND_RETURN_CHANNEL,
  UPDATE_USER_ACTIVITY_CHANNEL,
} from "../../ipc/channels.ts";
import { makeIpcMethod } from "../../ipc/DesktopIpc.ts";

export interface ForegroundReturnEvent {
  readonly awayMs: number;
  readonly returnedAt: number;
}

export interface ScientActivitySnapshot {
  /** True when no Scient app window is focused (all unfocused, minimized, hidden, or windowless). */
  readonly inBackground: boolean;
  /** Epoch ms when Scient entered continuous background inactivity, or null while in foreground. */
  readonly backgroundSince: number | null;
  /** Epoch ms of the most recent user interaction or foreground activity in Scient. */
  readonly lastActivityAt: number;
  /** Monotonic generation incremented on every foreground return or direct user activity. */
  readonly activityGeneration: number;
  /** Most recent foreground return event, if any. */
  readonly lastForegroundReturn: ForegroundReturnEvent | null;
}

/**
 * Pure state machine for app-level foreground/away and background inactivity tracking.
 * Safe to unit-test deterministically with synthetic timestamps.
 */
export class ScientActivityStateMachine {
  #focusedWindowIds = new Set<number>();
  #inBackground: boolean;
  #backgroundSince: number | null;
  #lastActivityAt: number;
  #activityGeneration = 0;
  #lastForegroundReturn: ForegroundReturnEvent | null = null;
  #suspendedOrLocked = false;

  constructor(nowMs: number, initiallyFocused = true) {
    this.#inBackground = !initiallyFocused;
    this.#backgroundSince = initiallyFocused ? null : nowMs;
    this.#lastActivityAt = nowMs;
  }

  snapshot(): ScientActivitySnapshot {
    return {
      inBackground: this.#inBackground,
      backgroundSince: this.#backgroundSince,
      lastActivityAt: this.#lastActivityAt,
      activityGeneration: this.#activityGeneration,
      lastForegroundReturn: this.#lastForegroundReturn,
    };
  }

  /** How long Scient has continuously been inactive in the background as of `nowMs`, or 0. */
  backgroundInactiveMs(nowMs: number): number {
    if (!this.#inBackground || this.#backgroundSince === null) return 0;
    return Math.max(0, nowMs - Math.max(this.#backgroundSince, this.#lastActivityAt));
  }

  /** Called when an app window gains focus or user activates Scient into foreground. */
  noteWindowFocus(windowId: number, nowMs: number): ForegroundReturnEvent | null {
    this.#focusedWindowIds.add(windowId);
    this.#suspendedOrLocked = false;
    const wasAwaySince = this.#inBackground ? this.#backgroundSince : null;
    this.#inBackground = false;
    this.#backgroundSince = null;
    this.#lastActivityAt = Math.max(this.#lastActivityAt, nowMs);
    this.#activityGeneration += 1;
    if (wasAwaySince !== null) {
      const awayMs = Math.max(0, nowMs - wasAwaySince);
      const event: ForegroundReturnEvent = { awayMs, returnedAt: nowMs };
      this.#lastForegroundReturn = event;
      return event;
    }
    return null;
  }

  /** Called when an app window blurs or closes. Enters background when no app window remains focused. */
  noteWindowBlurOrClose(windowId: number, nowMs: number): void {
    this.#focusedWindowIds.delete(windowId);
    if (this.#focusedWindowIds.size === 0 && !this.#inBackground) {
      this.#inBackground = true;
      this.#backgroundSince = nowMs;
    }
  }

  /** Called when all windows close (background/tray mode) or app is hidden/minimized. */
  noteAllWindowsBackgrounded(nowMs: number): void {
    this.#focusedWindowIds.clear();
    if (!this.#inBackground) {
      this.#inBackground = true;
      this.#backgroundSince = nowMs;
    }
  }

  /** Called on system suspend or screen lock. Counts as away so return after >=1h triggers cleanly. */
  noteSystemAway(nowMs: number): void {
    this.#suspendedOrLocked = true;
    this.#focusedWindowIds.clear();
    if (!this.#inBackground) {
      this.#inBackground = true;
      this.#backgroundSince = nowMs;
    }
  }

  /** Called on system resume or screen unlock when an app window is already visible & focused. */
  noteSystemReturn(
    hasFocusedWindow: boolean,
    focusedWindowId: number | null,
    nowMs: number,
  ): ForegroundReturnEvent | null {
    this.#suspendedOrLocked = false;
    if (hasFocusedWindow && focusedWindowId !== null) {
      return this.noteWindowFocus(focusedWindowId, nowMs);
    }
    return null;
  }

  /** Called on direct user interaction (IPC activity, menu action, file/URL open, tray return). */
  noteUserActivity(nowMs: number, bringsToForeground = false): ForegroundReturnEvent | null {
    this.#lastActivityAt = Math.max(this.#lastActivityAt, nowMs);
    this.#activityGeneration += 1;
    if (bringsToForeground && this.#inBackground) {
      const awayMs =
        this.#backgroundSince === null ? 0 : Math.max(0, nowMs - this.#backgroundSince);
      this.#inBackground = false;
      this.#backgroundSince = null;
      const event: ForegroundReturnEvent = { awayMs, returnedAt: nowMs };
      this.#lastForegroundReturn = event;
      return event;
    }
    // Even if an IPC event arrives while backgrounded (e.g. tray interaction), reset inactivity clock.
    if (this.#inBackground) {
      this.#backgroundSince = Math.max(this.#backgroundSince ?? nowMs, nowMs);
    }
    return null;
  }

  get isSuspendedOrLocked(): boolean {
    return this.#suspendedOrLocked;
  }
}

export class ScientActivityTracker extends Context.Service<
  ScientActivityTracker,
  {
    readonly snapshot: Effect.Effect<ScientActivitySnapshot>;
    readonly backgroundInactiveMs: Effect.Effect<number>;
    readonly noteUserActivity: (bringsToForeground?: boolean) => Effect.Effect<void>;
    readonly noteAllWindowsBackgrounded: Effect.Effect<void>;
    readonly foregroundReturns: Stream.Stream<ForegroundReturnEvent>;
    readonly register: Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/scient/automaticUpdates/activityTracker/ScientActivityTracker") {}

const make = Effect.gen(function* () {
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const nowMs = yield* Clock.currentTimeMillis;
  // Start conservatively in background until a visible, non-minimized window actually takes focus
  // (critical for quiet/windowless/hidden relaunches so inactivity tracking never stalls).
  const machine = new ScientActivityStateMachine(nowMs, false);
  const returns = yield* PubSub.sliding<ForegroundReturnEvent>(8);
  const registered = yield* Ref.make(false);

  const emitReturn = (event: ForegroundReturnEvent | null) =>
    event === null
      ? Effect.void
      : PubSub.publish(returns, event).pipe(
          Effect.andThen(
            electronWindow.sendAll(UPDATE_FOREGROUND_RETURN_CHANNEL, event).pipe(Effect.ignore),
          ),
        );

  const syncFocusedWindow = Effect.gen(function* () {
    const appWindows = yield* electronWindow.appWindows;
    const focused = appWindows.find(
      (win) => !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused(),
    );
    const now = yield* Clock.currentTimeMillis;
    if (focused) {
      yield* emitReturn(machine.noteWindowFocus(focused.id, now));
    } else {
      machine.noteAllWindowsBackgrounded(now);
    }
  }).pipe(Effect.ignore);

  const register = Effect.gen(function* () {
    if (yield* Ref.getAndSet(registered, true)) return;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    yield* syncFocusedWindow;

    yield* electronApp.on(
      "browser-window-created",
      (
        _event: unknown,
        window: {
          readonly id?: number;
          readonly on?: (ev: string, listener: () => void) => void;
        },
      ) => {
        if (!window || typeof window.id !== "number" || typeof window.on !== "function") return;
        const windowId = window.id;
        const markWindowAway = () => {
          runFork(
            Clock.currentTimeMillis.pipe(
              Effect.map((now) => {
                machine.noteWindowBlurOrClose(windowId, now);
              }),
            ),
          );
        };
        window.on("minimize", markWindowAway);
        window.on("hide", markWindowAway);
        window.on("closed", markWindowAway);
      },
    );
    yield* electronApp.on(
      "browser-window-focus",
      (
        _event: unknown,
        window: {
          readonly id?: number;
          readonly isDestroyed?: () => boolean;
          readonly isVisible?: () => boolean;
          readonly isMinimized?: () => boolean;
        },
      ) => {
        if (!window || typeof window.id !== "number") return;
        if (window.isDestroyed?.() || window.isVisible?.() === false || window.isMinimized?.()) {
          return;
        }
        const windowId = window.id;
        runFork(
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) => emitReturn(machine.noteWindowFocus(windowId, now))),
          ),
        );
      },
    );
    yield* electronApp.on(
      "browser-window-blur",
      (_event: unknown, window: { readonly id?: number }) => {
        if (!window || typeof window.id !== "number") return;
        const windowId = window.id;
        runFork(
          Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              machine.noteWindowBlurOrClose(windowId, now);
            }),
          ),
        );
      },
    );
    yield* electronApp.on("window-all-closed", () => {
      runFork(
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            machine.noteAllWindowsBackgrounded(now);
          }),
        ),
      );
    });
    yield* electronApp.on("hide", () => {
      runFork(
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            machine.noteAllWindowsBackgrounded(now);
          }),
        ),
      );
    });
    yield* electronApp.on("did-resign-active", () => {
      runFork(
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            machine.noteAllWindowsBackgrounded(now);
          }),
        ),
      );
    });
    yield* electronApp.on("did-become-active", () => {
      runFork(syncFocusedWindow);
    });
    yield* powerMonitor.onSimpleEvent("suspend", () => {
      runFork(
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            machine.noteSystemAway(now);
          }),
        ),
      );
    });
    yield* powerMonitor.onSimpleEvent("lock-screen", () => {
      runFork(
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            machine.noteSystemAway(now);
          }),
        ),
      );
    });
    yield* powerMonitor.onSimpleEvent("resume", () => {
      runFork(syncFocusedWindow);
    });
    yield* powerMonitor.onSimpleEvent("unlock-screen", () => {
      runFork(syncFocusedWindow);
    });
  });

  return ScientActivityTracker.of({
    snapshot: Effect.sync(() => machine.snapshot()),
    backgroundInactiveMs: Clock.currentTimeMillis.pipe(
      Effect.map((now) => machine.backgroundInactiveMs(now)),
    ),
    noteUserActivity: Effect.fn("ScientActivityTracker.noteUserActivity")(function* (
      bringsToForeground = false,
    ) {
      const now = yield* Clock.currentTimeMillis;
      yield* emitReturn(machine.noteUserActivity(now, bringsToForeground));
    }),
    noteAllWindowsBackgrounded: Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        machine.noteAllWindowsBackgrounded(now);
      }),
    ),
    foregroundReturns: Stream.fromPubSub(returns),
    register,
  });
});

export const layer = Layer.effect(ScientActivityTracker, make);

export const reportUserActivity = makeIpcMethod({
  channel: UPDATE_USER_ACTIVITY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.automaticUpdates.reportUserActivity")(function* () {
    const tracker = yield* Effect.serviceOption(ScientActivityTracker);
    if (tracker._tag === "Some") {
      yield* tracker.value.noteUserActivity(false);
    }
  }),
});

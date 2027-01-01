/**
 * DesktopStartupTiming - time from this process's start to a usable workspace, recorded once as an
 * `app.startup.timing` fact in the update-facts journal (same analytics gate and delivery). Only
 * coarse buckets reach the journal; the analytics contract accepts nothing finer.
 * @module DesktopStartupTiming
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { LAST_STARTED_VERSION_FILE } from "./lastStartedVersionFile.ts";
import { WindowsStartup } from "./WindowsStartup.ts";
import * as DesktopUpdateFacts from "../updateOutcomes/DesktopUpdateFacts.ts";

export type LaunchKind = "first-after-install" | "first-after-update" | "later" | "unknown";

/**
 * A launch is the first of its version when the last launch that started its backend ran another
 * version. With no such record, state an earlier launch left (its local environment id or desktop
 * settings) comes either from a build older than the record or from a first launch that stopped
 * before its backend was ready, so the kind is unknown.
 */
function classifyLaunch(input: {
  readonly lastStartedVersion: string | null;
  readonly appVersion: string;
  readonly ranBefore: boolean;
}): LaunchKind {
  if (input.lastStartedVersion === null) {
    return input.ranBefore ? "unknown" : "first-after-install";
  }
  return input.lastStartedVersion === input.appVersion ? "later" : "first-after-update";
}

/**
 * How long a launch or restart took to reach a stage. Steps roughly double, so each one is equally
 * coarse relative to the time: a warm launch on a fast computer lands under 2 s, while a first open
 * the operating system scans or reads from a cold disk, or an update restart, can take minutes.
 */
export function startupBucket(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "unknown";
  if (ms < 2_000) return "under-2s";
  if (ms < 4_000) return "2-4s";
  if (ms < 8_000) return "4-8s";
  if (ms < 15_000) return "8-15s";
  if (ms < 30_000) return "15-30s";
  if (ms < 60_000) return "30-60s";
  if (ms < 180_000) return "1-3m";
  if (ms < 600_000) return "3-10m";
  return "over-10m";
}

/** The platform as the analytics contract names it. */
export function analyticsPlatform(
  platform: NodeJS.Platform,
): "macos" | "windows" | "linux" | "other" {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  if (platform === "linux") return "linux";
  return "other";
}

/** The architecture as the analytics contract names it. */
export function analyticsArchitecture(architecture: string): "arm64" | "x64" | "other" {
  return architecture === "arm64" || architecture === "x64" ? architecture : "other";
}

export class DesktopStartupTiming extends Context.Service<
  DesktopStartupTiming,
  {
    /** The primary backend answered for the first time in this process. */
    readonly backendReady: Effect.Effect<void>;
    /** The first main window was shown. */
    readonly windowShown: Effect.Effect<void>;
    /**
     * The renderer reports a connected, hydrated local workspace; only the first report counts.
     * Takes the ready time when run; the returned function journals it, with the update restart
     * the same report completed, if any.
     */
    readonly workspaceReady: (input: {
      readonly projectRestored: boolean;
    }) => Effect.Effect<(restartReadyMs: number | undefined) => Effect.Effect<void>>;
  }
>()("@t3tools/desktop/scient/startupTiming/DesktopStartupTiming") {}

const makeStartupTiming = (input: {
  readonly launchKind: LaunchKind;
  readonly platform: NodeJS.Platform;
  readonly architecture: string;
  /** Milliseconds since the desktop process started. */
  readonly sinceProcessStart: Effect.Effect<number>;
  readonly record: (
    properties: DesktopUpdateFacts.DesktopUpdateFactProperties,
  ) => Effect.Effect<void>;
}): DesktopStartupTiming["Service"] => {
  let backendReadyMs: number | undefined;
  let windowShownMs: number | undefined;
  let reported = false;
  return DesktopStartupTiming.of({
    backendReady: Effect.gen(function* () {
      if (backendReadyMs !== undefined) return;
      backendReadyMs = yield* input.sinceProcessStart;
      yield* (yield* WindowsStartup).mark("backend-ready", backendReadyMs);
    }),
    windowShown: Effect.gen(function* () {
      if (windowShownMs !== undefined) return;
      windowShownMs = yield* input.sinceProcessStart;
      yield* (yield* WindowsStartup).mark("window-shown", windowShownMs);
    }),
    workspaceReady: Effect.fn("DesktopStartupTiming.workspaceReady")(function* ({
      projectRestored,
    }) {
      if (reported) return () => Effect.void;
      reported = true;
      const uiReadyMs = yield* input.sinceProcessStart;
      // The restart clock is sampled before either measurement logs or performs I/O.
      const startup = yield* WindowsStartup;
      const requested = startup.backendRequestedMs?.();
      return (restartReadyMs) => {
        const record = input.record({
          launchKind: input.launchKind,
          platform: analyticsPlatform(input.platform),
          architecture: analyticsArchitecture(input.architecture),
          uiReadyBucket: startupBucket(uiReadyMs),
          ...(requested === undefined ? {} : { shellBucket: startupBucket(requested) }),
          ...(requested !== undefined && backendReadyMs !== undefined && backendReadyMs >= requested
            ? { backendWaitBucket: startupBucket(backendReadyMs - requested) }
            : {}),
          ...(backendReadyMs !== undefined && uiReadyMs >= backendReadyMs
            ? { restoreBucket: startupBucket(uiReadyMs - backendReadyMs) }
            : {}),
          ...(backendReadyMs === undefined
            ? {}
            : { backendReadyBucket: startupBucket(backendReadyMs) }),
          ...(windowShownMs === undefined
            ? {}
            : { windowShownBucket: startupBucket(windowShownMs) }),
          // This can overlap restoration. Subtract the milestones, not their coarse buckets.
          ...(windowShownMs !== undefined && windowShownMs <= uiReadyMs
            ? { windowToReadyBucket: startupBucket(uiReadyMs - windowShownMs) }
            : {}),
          ...(restartReadyMs === undefined
            ? {}
            : { restartReadyBucket: startupBucket(restartReadyMs) }),
          projectRestored,
        });
        return startup.mark("workspace-ready", uiReadyMs).pipe(Effect.andThen(record));
      };
    }),
  });
};

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const facts = yield* DesktopUpdateFacts.DesktopUpdateFacts;

  // Read before this launch's backend is ready: startup recovery then records this version.
  const lastStartedVersion = yield* fileSystem
    .readFileString(environment.path.join(environment.stateDir, LAST_STARTED_VERSION_FILE))
    .pipe(
      Effect.map((text) => text.trim() || null),
      Effect.orElseSucceed(() => null),
    );
  const ranBefore =
    lastStartedVersion === null &&
    (yield* Effect.forEach(
      [
        environment.path.join(environment.stateDir, "environment-id"),
        environment.desktopSettingsPath,
      ],
      (path) => fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false)),
    )).some(Boolean);
  const launchKind = classifyLaunch({
    lastStartedVersion,
    appVersion: environment.appVersion,
    ranBefore,
  });

  return makeStartupTiming({
    launchKind,
    platform: environment.platform,
    architecture: environment.processArch,
    // Node's performance clock starts with the process, so this is time since process start.
    sinceProcessStart: Effect.sync(() => performance.now()),
    record: (properties) => facts.record("app.startup.timing", properties),
  });
});

export const layer = Layer.effect(DesktopStartupTiming, make);

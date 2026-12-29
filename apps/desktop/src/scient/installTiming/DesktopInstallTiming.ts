/**
 * DesktopInstallTiming - reports the times the Windows installer left for its next launch, once,
 * as an `app.install.timing` fact in the update-facts journal (same analytics gate and delivery).
 * It does nothing until the workspace is usable, and then works in the background.
 * @module DesktopInstallTiming
 */
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  decodeInstallerTimes,
  installerDurations,
  WINDOWS_INSTALL_TIMING_FILE,
} from "@t3tools/shared/scientInstallerTimes";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopStartupTiming from "../startupTiming/DesktopStartupTiming.ts";
import * as DesktopUpdateFacts from "../updateOutcomes/DesktopUpdateFacts.ts";

/** Even with local phase timings the installer writes only a few hundred bytes. */
const MAX_FILE_BYTES = 1_024;

export class DesktopInstallTiming extends Context.Service<
  DesktopInstallTiming,
  {
    /** The first usable workspace starts the report and does not wait for it; later calls do nothing. */
    readonly workspaceReady: (input: {
      readonly restartConfirmedAt: number | undefined;
    }) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/scient/installTiming/DesktopInstallTiming") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const facts = yield* DesktopUpdateFacts.DesktopUpdateFacts;
  const { LOCALAPPDATA } = yield* HostProcess.Environment;
  const scope = yield* Scope.Scope;
  // A development app must not take the installed app's file.
  const path =
    environment.platform === "win32" && environment.isPackaged && LOCALAPPDATA
      ? environment.path.join(LOCALAPPDATA, WINDOWS_INSTALL_TIMING_FILE)
      : undefined;

  /** The file's text, only once it is deleted: a file that stays must not be reported again. */
  const take = Effect.fn("DesktopInstallTiming.take")(function* (file: string) {
    const info = yield* fileSystem.stat(file);
    if (info.type !== "File") return "";
    const text = Number(info.size) <= MAX_FILE_BYTES ? yield* fileSystem.readFileString(file) : "";
    yield* fileSystem.remove(file);
    return text;
  });

  const report = Effect.fn("DesktopInstallTiming.report")(function* (
    file: string,
    restartConfirmedAt: number | undefined,
  ) {
    const times = decodeInstallerTimes(yield* take(file));
    if (Option.isNone(times) || times.value.appVersion !== environment.appVersion) return;
    const durations = installerDurations({
      times: times.value,
      restartConfirmedAt,
      // When this process started, by the same wall clock as the installer.
      processStartedAt: performance.timeOrigin,
    });
    const buckets = Object.fromEntries(
      Object.entries(durations).flatMap(([name, ms]) =>
        ms === undefined
          ? []
          : [[name.replace(/Ms$/u, "Bucket"), DesktopStartupTiming.startupBucket(ms)]],
      ),
    );
    if (Object.keys(buckets).length === 0) return;
    yield* facts.record("app.install.timing", {
      platform: DesktopStartupTiming.analyticsPlatform(environment.platform),
      architecture: DesktopStartupTiming.analyticsArchitecture(environment.processArch),
      installKind: times.value.kind,
      ...buckets,
    });
  });

  let started = false;
  return DesktopInstallTiming.of({
    workspaceReady: Effect.fn("DesktopInstallTiming.workspaceReady")(function* ({
      restartConfirmedAt,
    }) {
      if (started || path === undefined) return;
      started = true;
      // Most launches have no file, and no failure here may reach the app.
      yield* report(path, restartConfirmedAt).pipe(Effect.ignoreCause, Effect.forkIn(scope));
    }),
  });
});

export const layer = Layer.effect(DesktopInstallTiming, make);

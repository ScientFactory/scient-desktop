// SCIENT-OWNED: whether Scient keeps running in the background before the person chooses.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";

export class DesktopBackgroundDefault extends Context.Service<
  DesktopBackgroundDefault,
  {
    /** The switch's value while no choice is stored. */
    readonly enabledByDefault: boolean;
  }
>()("@t3tools/desktop/scient/backgroundRunning/DesktopBackgroundDefault") {}

/**
 * On by default where a way back is always on screen: the Dock on macOS, the tray on Windows. A
 * Linux desktop shows the tray only with a status notifier host (stock GNOME has none), and with
 * no tray closing the last window would leave Scient running out of sight.
 */
export function enabledByDefault(platform: NodeJS.Platform, linuxTrayHost: boolean): boolean {
  if (platform === "darwin" || platform === "win32") return true;
  return platform === "linux" && linuxTrayHost;
}

const STATUS_NOTIFIER = "org.kde.StatusNotifierWatcher";
const HOST_REGISTERED = "IsStatusNotifierHostRegistered";

// glib's gdbus first; dbus-send for desktops without glib's tools (some KDE installs). A timed-out
// query waits for its process to exit, so one that ignores SIGTERM is killed soon after.
const queryOptions = { stdin: "ignore", stderr: "ignore", forceKillAfter: "100 millis" } as const;
const hostQueries = [
  {
    command: ChildProcess.make(
      "gdbus",
      [
        "call",
        "--session",
        "--dest",
        STATUS_NOTIFIER,
        "--object-path",
        "/StatusNotifierWatcher",
        "--method",
        "org.freedesktop.DBus.Properties.Get",
        STATUS_NOTIFIER,
        HOST_REGISTERED,
      ],
      queryOptions,
    ),
    // `(<true>,)`
    parse: (output: string) =>
      /<true>/.test(output) ? true : /<false>/.test(output) ? false : undefined,
  },
  {
    command: ChildProcess.make(
      "dbus-send",
      [
        "--session",
        "--print-reply",
        `--dest=${STATUS_NOTIFIER}`,
        "/StatusNotifierWatcher",
        "org.freedesktop.DBus.Properties.Get",
        `string:${STATUS_NOTIFIER}`,
        `string:${HOST_REGISTERED}`,
      ],
      queryOptions,
    ),
    // `variant       boolean true`
    parse: (output: string) =>
      /boolean true/.test(output) ? true : /boolean false/.test(output) ? false : undefined,
  },
] as const;

/**
 * Whether a status notifier host (the tray area Electron's Linux tray icon registers with) runs
 * on the session bus. Unknown counts as none.
 */
export const readLinuxTrayHost = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  for (const query of hostQueries) {
    const answer = query.parse(
      yield* spawner.string(query.command).pipe(Effect.orElseSucceed(() => "")),
    );
    if (answer !== undefined) return answer;
  }
  return false;
}).pipe(
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => false),
);

const make = Effect.gen(function* () {
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  // Resolved before startup reads the switch; only Linux needs to ask.
  const linuxTrayHost = platform === "linux" ? yield* readLinuxTrayHost : false;
  return DesktopBackgroundDefault.of({
    enabledByDefault: enabledByDefault(platform, linuxTrayHost),
  });
});

export const layer = Layer.effect(DesktopBackgroundDefault, make);

export const layerTest = (enabled: boolean) =>
  Layer.succeed(
    DesktopBackgroundDefault,
    DesktopBackgroundDefault.of({ enabledByDefault: enabled }),
  );

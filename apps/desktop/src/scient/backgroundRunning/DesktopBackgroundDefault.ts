// SCIENT-OWNED: whether Scient keeps running in the background before the person chooses.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { linuxTrayHostAvailable } from "../../window/LinuxTrayHost.ts";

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

const make = Effect.gen(function* () {
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  // Resolved before startup reads the switch; only Linux needs to ask.
  const linuxTrayHost = platform === "linux" ? yield* linuxTrayHostAvailable : false;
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

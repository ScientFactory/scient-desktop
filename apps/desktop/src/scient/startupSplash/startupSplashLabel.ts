import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import type * as DesktopWslEnvironment from "../../wsl/DesktopWslEnvironment.ts";

export const STARTING_SCIENT_SPLASH_LABEL = "Starting Scient…";

// Scient also shows T3's WSL splash for an early Dock click or a cancelled Quit. Decide as the
// backend configuration picks the primary, on each read, so a Windows fallback relabels it.
// `null` keeps T3's WSL label.
export const startupSplashLabel = Effect.fn("desktop.startupSplash.label")(function* (
  settings: DesktopAppSettings.DesktopAppSettings["Service"],
  wslEnvironment: Option.Option<DesktopWslEnvironment.DesktopWslEnvironment["Service"]>,
) {
  if (Option.isNone(wslEnvironment)) return STARTING_SCIENT_SPLASH_LABEL;
  const current = yield* settings.get;
  const useWsl =
    current.wslOnly && current.wslBackendEnabled && (yield* wslEnvironment.value.isAvailable);
  return useWsl ? null : STARTING_SCIENT_SPLASH_LABEL;
});

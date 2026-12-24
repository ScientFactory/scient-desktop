// SCIENT-OWNED: the install at launch, as startup runs it.
import * as Effect from "effect/Effect";

import * as DesktopShutdown from "../../app/DesktopShutdown.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import { externalActivationPending } from "./launchActivation.ts";

/**
 * Installs an update an earlier run downloaded, before the backend starts, with the connecting
 * splash up meanwhile. False when shutdown was requested meanwhile: startup then ends here, so no
 * backend or window starts while the lifecycle shuts down.
 */
export const installAtLaunch = Effect.gen(function* () {
  const shutdown = yield* DesktopShutdown.DesktopShutdown;
  yield* (yield* DesktopUpdates.DesktopUpdates).installReadyUpdateAtLaunch({
    onAttempt: (yield* DesktopWindow.DesktopWindow).showConnectingSplash,
    shutdown,
    activationPending: externalActivationPending,
  });
  return !(yield* shutdown.isRequested);
}).pipe(Effect.withSpan("scient.automaticUpdates.installAtLaunch"));

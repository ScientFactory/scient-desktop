// SCIENT-OWNED: Quit destroys the windows, so their pages get none of the usual events for being closed.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { ElectronWindow } from "../../electron/ElectronWindow.ts";

/** A page that hangs must not keep Scient from quitting. */
const PATIENCE = Duration.millis(500);

/**
 * Tells every app window that it is about to be destroyed, and waits until it has heard. Workbooks note then that their
 * unsaved edits were not saved. Without that, they have to ask on the next start. Only for when nothing calls it off.
 */
export const announceQuit = Effect.gen(function* () {
  yield* Effect.forEach(
    yield* (yield* ElectronWindow).appWindows,
    // Reading the contents of a window that is gone throws, which must not keep the others from hearing.
    (window) =>
      Effect.promise(() =>
        window.webContents.executeJavaScript('void dispatchEvent(new Event("scient:quit"))'),
      ).pipe(Effect.timeout(PATIENCE), Effect.ignoreCause),
    { concurrency: "unbounded", discard: true },
  );
}).pipe(Effect.ignoreCause, Effect.withSpan("scient.quitGuard.announceQuit"));

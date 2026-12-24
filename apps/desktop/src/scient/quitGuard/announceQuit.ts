// SCIENT-OWNED: Quit destroys the windows, so their pages get none of the usual events for being closed.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Electron from "electron";

/** A page that hangs must not keep Scient from quitting. */
const PATIENCE = Duration.millis(500);

/**
 * Tells every page that Scient is about to quit, and waits until it has heard. Workbooks note then that their unsaved
 * edits were not saved. Without that, they have to ask on the next start.
 */
export const announceQuitTo = (
  windows: ReadonlyArray<{
    readonly webContents: Pick<Electron.WebContents, "executeJavaScript">;
  }>,
) =>
  Effect.forEach(
    windows,
    ({ webContents }) =>
      Effect.promise(() =>
        webContents.executeJavaScript('void dispatchEvent(new Event("scient:quit"))'),
      ).pipe(Effect.timeout(PATIENCE), Effect.ignoreCause),
    { concurrency: "unbounded", discard: true },
  );

export const announceQuit = Effect.suspend(() =>
  announceQuitTo(Electron.BrowserWindow.getAllWindows()),
).pipe(Effect.ignoreCause, Effect.withSpan("scient.quitGuard.announceQuit"));

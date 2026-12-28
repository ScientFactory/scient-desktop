// oxlint-disable effecttsgo/node-builtin-import -- History is read when the first window asks, inside a synchronous Electron event.
import * as NodeFS from "node:fs";
import { listFileApps, openFileWith } from "@t3tools/shared/hostOpenWith";
import { app, clipboard, shell, type DownloadItem, type Session, type WebContents } from "electron";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import type { DesktopBrowserHost } from "../../preview/DesktopBrowserHost.ts";
import { copyDownloadToDirectory } from "../../preview/DownloadCopy.ts";
import { DownloadList, type DownloadOwner } from "./downloadList.ts";

/** What people download in Scient Browser on this computer (docs/user/browser-downloads.md). */
export class BrowserDownloads extends Context.Service<
  BrowserDownloads,
  {
    readonly list: DownloadList;
    /** Sends a session's downloads where they belong: a person's to Downloads, an agent's to it. */
    readonly follow: (
      session: Pick<Session, "on">,
      owner: DownloadOwner,
      host: Pick<DesktopBrowserHost["Service"], "humanStartedDownload" | "placeDownload">,
    ) => void;
  }
>()("@t3tools/desktop/scient/browser/BrowserDownloads") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const clock = yield* Clock.Clock;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const runPromise = Effect.runPromiseWith(context);
  const historyFile = environment.path.join(environment.stateDir, "browser-downloads.json");
  const downloadsFolder = () => app.getPath("downloads");

  const list = new DownloadList({
    stagingDirectory: environment.path.join(environment.stateDir, "browser-downloads"),
    readHistory: () =>
      NodeFS.existsSync(historyFile) ? NodeFS.readFileSync(historyFile, "utf8") : null,
    writeHistory: (contents) =>
      runPromise(writeFileStringAtomically({ filePath: historyFile, contents })),
    save: (stagedPath, fileName) =>
      runPromise(copyDownloadToDirectory(stagedPath, fileName, downloadsFolder())),
    listApps: (path) => runPromise(listFileApps(path)),
    openWith: async (path, app) => {
      await runPromise(openFileWith(path, app));
    },
    copyPath: (path) => clipboard.writeText(path),
    openPath: (path) => shell.openPath(path),
    showInFolder: (path) => shell.showItemInFolder(path),
    openDownloadsFolder: () => shell.openPath(downloadsFolder()),
    onProblem: (operation, code) =>
      void runPromise(Effect.logWarning("browser download problem", { operation, code })),
    now: () => clock.currentTimeMillisUnsafe(),
  });
  yield* Effect.forkScoped(Effect.promise(() => list.clearLeftovers()));

  return BrowserDownloads.of({
    list,
    follow: (session, owner, host) => {
      session.on("will-download", (_event, item: DownloadItem, source: WebContents) => {
        if (!host.humanStartedDownload(source, item)) {
          host.placeDownload(source, item);
          return;
        }
        list.start(owner, item, (stagedPath, save) =>
          host.placeDownload(
            source,
            item,
            (path, fileName) => Effect.promise(() => save(path, fileName)),
            stagedPath,
          ),
        );
      });
    },
  });
});

export const layer = Layer.effect(BrowserDownloads, make);

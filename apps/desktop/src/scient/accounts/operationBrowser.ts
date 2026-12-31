// oxlint-disable effecttsgo/node-builtin-import -- A nonpersistent partition belongs to just one operation.
import * as NodeCrypto from "node:crypto";
import type * as Electron from "electron";
import { auxiliaryWindows } from "../../electron/auxiliaryWindows.ts";

export function createOperationBrowser(electron: typeof Electron) {
  const host = new electron.BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    skipTaskbar: true,
    webPreferences: {
      partition: "operation-" + NodeCrypto.randomUUID(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  auxiliaryWindows.add(host);
  try {
    const page = host.webContents;
    const session = page.session;
    session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    page.setWindowOpenHandler(() => ({ action: "deny" }));
    const deny = (event: Electron.Event) => event.preventDefault();
    session.on("will-download", deny);
    host.once("closed", () => {
      session.off("will-download", deny);
      session.setPermissionRequestHandler(null);
      session.setPermissionCheckHandler(null);
      void session.clearStorageData().catch(() => undefined);
    });
    page.once("render-process-gone", () => {
      if (!host.isDestroyed()) host.destroy();
    });
    // DOM ready can precede completion of loadURL. Attaching during this interval
    // lets a first navigation supersede the blank document while it is committing.
    const ready = page.loadURL("about:blank").then(
      () => !host.isDestroyed(),
      () => {
        if (!host.isDestroyed()) host.destroy();
        return false;
      },
    );
    return { host, ready };
  } catch (error) {
    host.destroy();
    throw error;
  }
}

// A single unused blank page may be borrowed once. Never pool a page after attachment.
let blank: ReturnType<typeof createOperationBrowser> | undefined;
export function prepareOperationBrowser(electron: typeof Electron) {
  if (blank && !blank.host.isDestroyed()) return;
  const page = createOperationBrowser(electron);
  blank = page;
  const dispose = () => {
    if (blank !== page) return;
    blank = undefined;
    if (!page.host.isDestroyed()) page.host.destroy();
  };
  // oxlint-disable-next-line effecttsgo/global-timers -- Owned by the unused native window.
  const timeout = setTimeout(dispose, 120_000);
  page.host.once("closed", () => {
    clearTimeout(timeout);
    if (blank === page) blank = undefined;
  });
  return dispose;
}
export function takeOperationBrowser(electron: typeof Electron) {
  const page = blank;
  blank = undefined;
  return page && !page.host.isDestroyed() ? page : createOperationBrowser(electron);
}

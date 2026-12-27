// Runs in extension pages and workers, and on the Chrome Web Store; other web pages get nothing.
import "electron-chrome-extensions/preload";
import { contextBridge, ipcRenderer } from "electron";

import { makeStorePageApi, STORE_ORIGIN } from "./scient/browserExtensions/storePage.ts";

// Chromium also gives extensions `browser`, an object of its own, which the library leaves as
// Electron made it: without `permissions`, `tabs` and the rest. It becomes the completed `chrome`.
if (process.type === "service-worker" || location.href.startsWith("chrome-extension://"))
  contextBridge.executeInMainWorld({
    func: () => {
      const page = globalThis as unknown as { chrome?: unknown };
      if (page.chrome)
        Object.defineProperty(page, "browser", {
          value: page.chrome,
          configurable: true,
          writable: true,
        });
    },
  });
// The store's own page, in a tab: its "Add to Chrome" button adds to the tab's profile.
else if (location.origin === STORE_ORIGIN && window.top === window) {
  contextBridge.exposeInMainWorld(
    "scientWebStore",
    makeStorePageApi(ipcRenderer, process.versions.chrome),
  );
  contextBridge.executeInMainWorld({
    func: () => {
      type Api = Record<string, object>;
      const page = globalThis as unknown as { chrome?: Api; scientWebStore: Api };
      const { webstorePrivate, management, runtime } = page.scientWebStore;
      const chrome = (page.chrome ??= {});
      chrome.webstorePrivate = webstorePrivate!;
      chrome.management = Object.assign(chrome.management ?? {}, management);
      chrome.runtime = Object.assign(chrome.runtime ?? {}, runtime);
    },
  });
}

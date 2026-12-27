// Runs in extension pages and workers, and on the Chrome Web Store; other web pages get nothing.
import "./scient/browserExtensions/preloadFirst.ts";
import "electron-chrome-extensions/preload";
import { contextBridge, ipcRenderer } from "electron";

import { makeStorePageApi, STORE_ORIGIN } from "./scient/browserExtensions/storePage.ts";

if (process.type === "service-worker" || location.href.startsWith("chrome-extension://"))
  contextBridge.executeInMainWorld({
    func: () => {
      type Api = Record<string, unknown> & {
        runtime?: { getManifest?: () => { permissions?: unknown } };
      };
      const page = globalThis as unknown as { chrome?: Api; scientFreeze?: typeof Object.freeze };
      if (page.scientFreeze) Object.freeze = page.scientFreeze;
      delete page.scientFreeze;
      const chrome = page.chrome;
      if (!chrome) return;
      // Chromium also gives extensions `browser`, an object of its own, which the library leaves
      // as Electron made it: without `permissions`, `tabs` and the rest. It becomes `chrome`.
      Object.defineProperty(page, "browser", { value: chrome, configurable: true, writable: true });

      // An API the manifest requires and Electron doesn't have would be undefined, and a worker
      // that listens to it as it starts would never run. It exists instead: its events never
      // fire, and its calls fail.
      const permissions = chrome.runtime?.getManifest?.().permissions;
      const event = {
        addListener() {},
        removeListener() {},
        hasListener: () => false,
        hasListeners: () => false,
      };
      // Permissions that name no API of their own.
      const none =
        /^(activeTab|background|clipboard|declarativeNetRequest|favicon|geolocation|nativeMessaging|unlimitedStorage|webRequest)/;
      for (const name of Array.isArray(permissions) ? (permissions as unknown[]) : []) {
        if (typeof name !== "string" || !/^[a-z][A-Za-z]*$/.test(name) || none.test(name)) continue;
        if (chrome[name] !== undefined) continue;
        const call =
          (key: string) =>
          (...given: unknown[]) => {
            const last = given.at(-1);
            if (typeof last === "function") return void queueMicrotask(last as () => void);
            return Promise.reject(
              new Error(`chrome.${name}.${key} is not available in this browser`),
            );
          };
        const api = new Proxy(
          {},
          {
            get: (_, key) =>
              typeof key !== "string" ? undefined : /^on[A-Z]/.test(key) ? event : call(key),
          },
        );
        Object.defineProperty(chrome, name, { value: api, configurable: true, enumerable: true });
      }
      // Each API stays the one it is now. When another extension loads, Chromium gives every open
      // page and worker its own again, which know nothing of Scient's tabs; it can't replace
      // these. An extension still can, and can add its own beside them.
      for (const name of Object.keys(chrome))
        Object.defineProperty(chrome, name, {
          value: chrome[name],
          configurable: false,
          writable: true,
          enumerable: true,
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

// Runs in extension pages and workers, and on the Chrome Web Store; other web pages get nothing.
import { contextBridge, ipcRenderer } from "electron";

import { makeStorePageApi, STORE_ORIGIN } from "./scient/browserExtensions/storePage.ts";

/** A toolbar icon as pictures, sent the way the library sends one. Its name is checked there. */
const sendIcon = (id: string, details: object) =>
  ipcRenderer.invoke("crx-msg", id, "browserAction.setIcon", details).then(() => undefined);

const ownPage =
  process.type === "service-worker" || location.href.startsWith("chrome-extension://");
// An offscreen page has no world of its own for this script, and Chrome gives it `chrome.runtime`
// alone: nothing is added there, the library's APIs neither.
if (ownPage && process.contextIsolated) {
  // Required, not imported: only here, and in this order.
  require("./scient/browserExtensions/preloadFirst.ts");
  require("electron-chrome-extensions/preload");
  contextBridge.executeInMainWorld({
    args: [sendIcon],
    func: (send: typeof sendIcon) => {
      type Pixels = ImageData | Record<string, ImageData>;
      type Icon = { imageData?: Pixels };
      type Api = Record<string, unknown> & {
        runtime?: {
          id?: string;
          getManifest?: () => { permissions?: unknown; manifest_version?: number };
        };
        action?: { setIcon?: (icon: Icon, done?: () => void) => unknown };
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
      // A call whose answer is the same on any computer gets it. Dark Reader's popup waits for
      // its font list for good otherwise: with the API there, it no longer uses its own.
      const answers: Record<string, () => unknown> = {
        // A list of its own for each caller.
        "fontSettings.getFontList": () =>
          ["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui"].map((fontId) => ({
            fontId,
            displayName: fontId,
          })),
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
            const answer = answers[`${name}.${key}`]?.();
            if (typeof last === "function") {
              const done = last as (answer?: unknown) => void;
              return void queueMicrotask(() => (answer === undefined ? done() : done(answer)));
            }
            return answer === undefined
              ? Promise.reject(new Error(`chrome.${name}.${key} is not available in this browser`))
              : Promise.resolve(answer);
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
      // The library's events throw when asked whether a listener is theirs, and Zotero asks as it
      // starts. Each keeps its own.
      type Heard = { hasListener: (listener: unknown) => boolean };
      const listeners = new WeakMap<object, Set<unknown>>();
      const never = () => {};
      const libraryEvent = (() => {
        for (const api of Object.values(chrome)) {
          if (!api || typeof api !== "object") continue;
          for (const each of Object.values(api) as ReadonlyArray<Partial<Heard> | null>) {
            if (typeof each?.hasListener !== "function") continue;
            try {
              each.hasListener(never);
            } catch {
              return each;
            }
          }
        }
        return undefined;
      })();
      if (libraryEvent) {
        type Listen = (this: object, listener: unknown) => void;
        const events = Object.getPrototypeOf(libraryEvent) as {
          addListener: Listen;
          removeListener: Listen;
          hasListener: (this: object, listener: unknown) => boolean;
          hasListeners: (this: object) => boolean;
        };
        const { addListener, removeListener } = events;
        events.addListener = function (listener) {
          listeners.set(this, (listeners.get(this) ?? new Set()).add(listener));
          addListener.call(this, listener);
        };
        events.removeListener = function (listener) {
          listeners.get(this)?.delete(listener);
          removeListener.call(this, listener);
        };
        events.hasListener = function (listener) {
          return listeners.get(this)?.has(listener) ?? false;
        };
        events.hasListeners = function () {
          return (listeners.get(this)?.size ?? 0) > 0;
        };
      }
      // The library drops an icon given as pixels, and the button would be blank. The pixels go as
      // pictures instead, which it draws.
      const { action } = chrome;
      const id = chrome.runtime?.id;
      const asGiven = action?.setIcon;
      if (action && asGiven && id && chrome.runtime?.getManifest?.().manifest_version === 3) {
        const picture = async (pixels: ImageData) => {
          const canvas = new OffscreenCanvas(pixels.width, pixels.height);
          canvas.getContext("2d")?.putImageData(pixels, 0, 0);
          const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
          const text = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
          return `data:image/png;base64,${btoa(text)}`;
        };
        // In the order they were asked, each as it was then: a picture takes a moment to make, and
        // the caller may change what it gave meanwhile, or ask again for another tab.
        let earlier: Promise<unknown> = Promise.resolve();
        action.setIcon = (icon, done) => {
          const given = { ...icon };
          const pixels = given.imageData;
          const sent = earlier.then(async () => {
            if (!pixels) return void (await asGiven(given));
            const each: ReadonlyArray<readonly [string, ImageData]> =
              pixels instanceof ImageData ? [["", pixels]] : Object.entries(pixels);
            if (!each.length || each.some(([, one]) => !(one instanceof ImageData)))
              throw new TypeError("An icon's pixels are ImageData, one or by size");
            const pictures = await Promise.all(
              each.map(async ([size, one]) => [size, await picture(one)] as const),
            );
            const imageData =
              pixels instanceof ImageData ? pictures[0]?.[1] : Object.fromEntries(pictures);
            await send(id, { ...given, imageData });
          });
          earlier = sent.catch(() => undefined);
          if (typeof done !== "function") return sent;
          void sent.then(
            () => done(),
            () => done(),
          );
        };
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
}
// The store's own page, in a tab: its "Add to Chrome" button adds to the tab's profile.
else if (!ownPage && location.origin === STORE_ORIGIN && window.top === window) {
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

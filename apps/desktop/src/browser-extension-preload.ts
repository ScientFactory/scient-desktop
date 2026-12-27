// Runs in extension pages and workers, and on the Chrome Web Store; other web pages get nothing.
import { contextBridge, ipcRenderer } from "electron";

import { BROWSER_EXTENSIONS_SENDER_TAB_CHANNEL } from "./ipc/channels.ts";
import { makeStorePageApi, STORE_ORIGIN } from "./scient/browserExtensions/storePage.ts";

/** A toolbar icon as pictures, sent the way the library sends one. Its name is checked there. */
const sendIcon = (id: string, details: object) =>
  ipcRenderer.invoke("crx-msg", id, "browserAction.setIcon", details).then(() => undefined);
/** Scient's account of a tab, at once: a message's listeners run as it arrives. `false`: no tab. */
const senderTab = (id: unknown): object | false | null =>
  ipcRenderer.sendSync(BROWSER_EXTENSIONS_SENDER_TAB_CHANNEL, id) as object | false | null;

const ownPage =
  process.type === "service-worker" || location.href.startsWith("chrome-extension://");
// An offscreen page has no world of its own for this script, and Chrome gives it `chrome.runtime`
// alone: nothing is added there, the library's APIs neither.
if (ownPage && process.contextIsolated) {
  // Required, not imported: only here, and in this order.
  require("./scient/browserExtensions/preloadFirst.ts");
  require("electron-chrome-extensions/preload");
  contextBridge.executeInMainWorld({
    args: [sendIcon, senderTab],
    func: (send: typeof sendIcon, tabOf: typeof senderTab) => {
      type Pixels = ImageData | Record<string, ImageData>;
      type Icon = { imageData?: Pixels | null; path?: unknown };
      type Button = { setIcon?: (icon: Icon, done?: () => void) => unknown };
      type Api = Record<string, unknown> & {
        runtime?: Record<string, unknown> & {
          id?: string;
          getManifest?: () => { permissions?: unknown; manifest_version?: number };
        };
        action?: Button;
        browserAction?: Button;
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
      // The library's events throw when asked whether a listener is theirs (Zotero asks as it
      // starts), never drop one that was removed, and take the same one twice. Each event keeps
      // its own listeners instead, as Chrome does, and gives the library one that calls them.
      type Listener = (...args: unknown[]) => void;
      type Heard = { hasListener: (listener: Listener) => boolean };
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
        const events = Object.getPrototypeOf(libraryEvent) as {
          addListener: (this: object, listener: Listener) => void;
          removeListener: (this: object, listener: Listener) => void;
          hasListener: (this: object, listener: Listener) => boolean;
          hasListeners: (this: object) => boolean;
        };
        const { addListener, removeListener } = events;
        /** `live` is the one the library has now: it can't take one back, only stop sending. */
        const kept = new WeakMap<object, { readonly all: Set<Listener>; live?: object }>();
        events.addListener = function (listener) {
          if (typeof listener !== "function") return;
          const mine = kept.get(this) ?? { all: new Set<Listener>() };
          kept.set(this, mine);
          mine.all.add(listener);
          if (mine.live) return;
          const live = (mine.live = {});
          addListener.call(this, (...args) => {
            if (mine.live !== live) return;
            // A copy: a listener may add or remove others as it runs.
            for (const each of Array.from(mine.all))
              try {
                each(...args);
              } catch (error) {
                // As an error nothing caught: the others still hear the event.
                reportError(error);
              }
          });
        };
        events.removeListener = function (listener) {
          const mine = kept.get(this);
          if (!mine?.all.delete(listener) || mine.all.size > 0) return;
          delete mine.live;
          removeListener.call(this, never);
        };
        events.hasListener = function (listener) {
          return kept.get(this)?.all.has(listener) ?? false;
        };
        events.hasListeners = function () {
          return (kept.get(this)?.all.size ?? 0) > 0;
        };
      }
      // What a message says of the tab it came from is Electron's: the tab's id, address and title,
      // with every tab in window 0 and none in front, and a popup counted as a tab. Scient's account
      // of the tab goes over it before a listener hears the message; a page that is no tab has
      // none, as in Chrome.
      const told = new WeakSet<object>();
      const whole = (sender: unknown) => {
        const from = sender as { tab?: { id?: unknown } } | null | undefined;
        if (!from?.tab || told.has(from)) return;
        told.add(from);
        const tab = tabOf(from.tab.id) as { id?: unknown } | false | null;
        // Only a tab: an answer that never came arrives as something else.
        if (tab && typeof tab.id === "number") Object.assign(from.tab, tab);
        else if (tab === false) delete from.tab;
      };
      type Messages = {
        addListener: (listener: Listener, ...rest: unknown[]) => void;
        removeListener: (listener: Listener) => void;
        hasListener: (listener: Listener) => boolean;
      };
      const senders: ReadonlyArray<readonly [string, (args: ReadonlyArray<unknown>) => unknown]> = [
        ["onMessage", (args) => args[1]],
        ["onMessageExternal", (args) => args[1]],
        ["onConnect", ([port]) => (port as { sender?: unknown } | undefined)?.sender],
        ["onConnectExternal", ([port]) => (port as { sender?: unknown } | undefined)?.sender],
      ];
      for (const [name, senderOf] of senders) {
        const heard = chrome.runtime?.[name] as Messages | undefined;
        if (typeof heard?.addListener !== "function") continue;
        const { addListener, removeListener, hasListener } = heard;
        const given = new Map<Listener, Listener>();
        heard.addListener = (listener, ...rest) => {
          if (typeof listener !== "function") return addListener.call(heard, listener, ...rest);
          const mine =
            given.get(listener) ??
            function (this: unknown, ...args: unknown[]) {
              try {
                whole(senderOf(args));
              } catch {
                // The message is heard as Electron gave it.
              }
              return listener.apply(this, args) as void;
            };
          given.set(listener, mine);
          addListener.call(heard, mine, ...rest);
        };
        heard.removeListener = (listener) => {
          const mine = given.get(listener);
          if (!mine) return;
          removeListener.call(heard, mine);
          given.delete(listener);
        };
        heard.hasListener = (listener) => {
          const mine = given.get(listener);
          return mine ? hasListener.call(heard, mine) : false;
        };
      }
      // An icon's file is named as a page names any file: from where the page is (or where its
      // `<base>` says), or by its whole address. The library takes a path from the package's top,
      // so each becomes one.
      const fromTop = (path: unknown) => {
        if (typeof path !== "string") return path;
        try {
          const url = new URL(
            path,
            typeof document === "undefined" ? location.href : document.baseURI,
          );
          return url.origin === location.origin ? decodeURIComponent(url.pathname) : path;
        } catch {
          return path;
        }
      };
      const named = (path: unknown) =>
        path && typeof path === "object"
          ? Object.fromEntries(Object.entries(path).map(([size, one]) => [size, fromTop(one)]))
          : fromTop(path);
      const id = chrome.runtime?.id;
      const version = chrome.runtime?.getManifest?.().manifest_version;
      const { browserAction } = chrome;
      const byPath = browserAction?.setIcon;
      if (browserAction && byPath && version !== 3)
        browserAction.setIcon = (icon, ...rest) =>
          byPath(icon?.path === undefined ? icon : { ...icon, path: named(icon.path) }, ...rest);
      // The library drops an icon given as pixels, and the button would be blank. The pixels go as
      // pictures instead, which it draws.
      const { action } = chrome;
      const asGiven = action?.setIcon;
      if (action && asGiven && id && version === 3) {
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
          // Copied now, pixels and all: the caller may paint over them for its next tab.
          let given: Icon = {};
          let refused: unknown;
          try {
            given = structuredClone(icon ?? {});
          } catch (error) {
            refused = error ?? new TypeError("An icon's details can't be copied");
          }
          const pixels = given.imageData;
          if (given.path !== undefined) given.path = named(given.path);
          const sent = earlier.then(async () => {
            if (refused) throw refused;
            // None given, not one that is no pixels: that would blank the button.
            if (pixels === undefined || pixels === null) return void (await asGiven(given));
            const each: ReadonlyArray<readonly [string, ImageData]> =
              pixels instanceof ImageData ? [["", pixels]] : Object.entries(pixels as object);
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

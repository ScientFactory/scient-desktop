/**
 * The only file that knows `electron-chrome-extensions`; its private parts are named in `Internals`.
 * The library's own list of tabs and windows is replaced by views of Scient's, never a copy.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The last part of a folder's path.
import * as NodePath from "node:path";
import * as Electron from "electron";

import type { DesktopBrowserExtensionAction } from "@t3tools/contracts/scient/desktopBrowserExtensions";
import {
  activePreviewTab,
  lastPreviewWindow,
  previewTabs,
  watchPreviewTabs,
  type PreviewTab,
} from "../multiWindow/previewTabs.ts";
import { BROWSER_EXTENSIONS_SENDER_TAB_CHANNEL } from "../../ipc/channels.ts";
import { answerWithRules } from "../../preview/sessionWebRequest.ts";
import {
  answerFor,
  eventFor,
  refusal,
  seesTab,
  siteOf,
  withoutPage,
  type Asker,
} from "./access.ts";
import { grantsOf, mayHave } from "./permissions.ts";
import { newlyInstalled, noteRan, type Installed } from "./ranVersions.ts";
import { inExtensionPage, setRequestRules, writeRulesExtension } from "./requestRules.ts";
import { matchesWindowQuery, splitWindowQuery, type WindowQuery } from "./tabQuery.ts";

type Handler = (event: ExtensionEvent, ...args: never[]) => unknown;
interface ExtensionEvent {
  readonly type: "frame" | "service-worker";
  readonly sender: Electron.WebContents | Electron.ServiceWorkerMain;
  readonly extension: Electron.Extension;
}
interface MessageEvent {
  readonly type: string;
  readonly senderFrame?: { readonly url: string } | null;
  readonly serviceWorker?: { readonly scope: string };
}
interface Listener {
  readonly type: string;
  readonly extensionId: string;
  readonly host?: Electron.WebContents;
}
type ListenerCall = (event: MessageEvent, extensionId: string, name: string) => void;
interface Delegate {
  onAddListener: ListenerCall;
  onRemoveListener: ListenerCall;
}
interface TabDetails {
  id: number;
  windowId: number;
  active: boolean;
  index: number;
  url?: string;
}
interface WindowDetails {
  type: string;
  tabs: TabDetails[];
}
interface Popup extends NodeJS.EventEmitter {
  readonly extensionId: string;
  readonly browserWindow?: Electron.BrowserWindow;
  isDestroyed(): boolean;
  destroy(): void;
}
/** What this file uses of the library beyond its public interface, as of 4.10.0. */
interface Internals {
  readonly ctx: {
    readonly router: {
      readonly handlers: Map<string, unknown>;
      readonly listeners: Map<string, ReadonlyArray<Listener>>;
      readonly delegate: Delegate;
      filterListeners(keep: (listener: Listener) => boolean): void;
      handle(name: string, handler: Handler): void;
      addListener(listener: Listener, extensionId: string, name: string): void;
      sendEvent(extensionId: string | undefined, name: string, ...args: unknown[]): void;
      broadcastEvent(name: string, ...args: unknown[]): void;
      onExtensionMessage(
        event: MessageEvent,
        extensionId: string,
        name: string,
        ...args: unknown[]
      ): unknown;
    };
    readonly store: NodeJS.EventEmitter & Record<string, unknown>;
  };
  readonly api: {
    readonly browserAction: {
      popup?: Popup | undefined;
      readonly actionMap: Map<string, ActionDetails & { tabs: Record<number, ActionDetails> }>;
      onUpdate(): void;
      getPopupUrl(extensionId: string, tabId: number): string | undefined;
      activateClick(details: {
        extensionId: string;
        tabId: number;
        anchorRect: Electron.Rectangle;
      }): void;
      handleCRXRequest(request: { url: string }): Response;
    };
    readonly tabs: {
      getTabDetails(tab: Electron.WebContents): TabDetails;
      createTabDetails(tab: Electron.WebContents): TabDetails;
      onActivated(tabId: number): void;
      query(event: ExtensionEvent, query: object): TabDetails[];
      update(event: ExtensionEvent, tabId: number, props: object): Promise<unknown>;
    };
    readonly windows: {
      getWindowDetails(window: Electron.BrowserWindow): WindowDetails;
      createWindowDetails(window: Electron.BrowserWindow): WindowDetails;
    };
  };
}
interface ActionDetails {
  title?: string;
  text?: string;
  color?: string | ReadonlyArray<number>;
}

export interface ChromeApiHost {
  readonly stateDir: string;
  readonly preloadPath: string;
  readonly warn: (message: string, cause: unknown) => void;
  /** Opens a web page as a tab of the same profile, from one of its tabs. */
  readonly openPage: (from: PreviewTab, url: string) => void;
  /** An extension's icon, badge or title changed, or another tab became current. */
  readonly onChange: () => void;
}
export type ChromeApi = Awaited<ReturnType<typeof makeChromeApi>>;

const NEW_TAB_MS = 10_000;
const POPUP_CLOSE_MS = 250;
/** A popup not shown by then won't be; the next press opens a new one. */
const POPUP_LOAD_MS = 3_000;
/** What `chrome.identity.launchWebAuthFlow` takes. */
interface SignIn {
  readonly url?: string;
  readonly interactive?: boolean;
  readonly abortOnLoadForNonInteractive?: boolean;
  readonly timeoutMsForNonInteractive?: number;
}
/** A sign-in without the person that has not come back by then won't. */
const SILENT_SIGN_IN_MS = 60_000;
/** An extension's own windows at once. A page that opens itself as it loads would never stop. */
const OWN_WINDOWS = 20;
const isWebPage = (url: string) => /^https?:\/\//i.test(url);
const byte = (value: number) => Math.round(value).toString(16).padStart(2, "0");
const cssColor = (color: ActionDetails["color"]) =>
  color === undefined || typeof color === "string"
    ? color
    : `#${byte(color[0] ?? 0)}${byte(color[1] ?? 0)}${byte(color[2] ?? 0)}`;

/** `url` is as an extension gave it: `action.setPopup` keeps a `false` as it came. */
const ownPage = (id: string, url: unknown) =>
  id !== "" && typeof url === "string" && url.startsWith(`chrome-extension://${id}/`);
/** Whether a call came from a page or the worker of the extension it names. */
const isFrom = (event: MessageEvent, id: string) =>
  ownPage(id, event.type === "frame" ? event.senderFrame?.url : event.serviceWorker?.scope);

const checked = new WeakSet<Delegate>();
/**
 * The library adds and removes an extension's listeners on any caller's word. Its one delegate
 * serves every session, and each worker takes these when it starts.
 */
function checkListenerCalls(delegate: Delegate) {
  if (checked.has(delegate)) return;
  checked.add(delegate);
  const calls = [
    ["crx-add-listener", "onAddListener"],
    ["crx-remove-listener", "onRemoveListener"],
  ] as const;
  for (const [channel, key] of calls) {
    const call = delegate[key];
    const own: ListenerCall = (event, id, name) => {
      if (isFrom(event, id)) call(event, id, name);
    };
    Electron.ipcMain.off(channel, call);
    Electron.ipcMain.on(channel, own);
    delegate[key] = own;
  }
}

/** Each session's account of the tab a message came from; `false` for a page that is no tab. */
const senderTabs = new WeakMap<Electron.Session, (id: unknown) => object | false | null>();
let answersPages = false;
/**
 * Electron tells an extension the id, address and title of the tab a message came from, and no
 * more: every tab is in window 0 and none is in front, and a popup counts as a tab. The page or
 * worker that hears the message asks here for the rest as it arrives (`browser-extension-preload.ts`).
 */
function answerSenderTabs(session: Electron.Session, find: (id: unknown) => object | false | null) {
  // Always an answer: the page or worker that asked waits for it.
  const tabOf = (id: unknown) => {
    try {
      return find(id);
    } catch {
      return null;
    }
  };
  senderTabs.set(session, tabOf);
  const listening = new WeakSet<object>();
  session.serviceWorkers.on("running-status-changed", ({ runningStatus, versionId }) => {
    if (runningStatus !== "starting") return;
    const worker = session.serviceWorkers.getWorkerFromVersionID(versionId);
    if (!worker?.scope.startsWith("chrome-extension://") || listening.has(worker)) return;
    listening.add(worker);
    worker.ipc.on(BROWSER_EXTENSIONS_SENDER_TAB_CHANNEL, (event, id: unknown) => {
      event.returnValue = tabOf(id);
    });
  });
  if (answersPages) return;
  answersPages = true;
  Electron.ipcMain.on(BROWSER_EXTENSIONS_SENDER_TAB_CHANNEL, (event, id: unknown) => {
    let tab: object | false | null = null;
    try {
      const own = event.senderFrame?.url.startsWith("chrome-extension://");
      tab = (own ? senderTabs.get(event.sender.session)?.(id) : null) ?? null;
    } finally {
      event.returnValue = tab;
    }
  });
}

/** The extension APIs for one browser session. A session has one, kept for as long as it lives. */
export async function makeChromeApi(session: Electron.Session, host: ChromeApiHost) {
  // Loaded at first use: the library changes Electron's schemes if it runs before the app is ready.
  const { ElectronChromeExtensions } = await import("electron-chrome-extensions");
  // It would register its preload from a path that a bundle doesn't have.
  (
    ElectronChromeExtensions.prototype as unknown as { prependPreload: () => Promise<void> }
  ).prependPreload = async () => {};

  /** Windows the extensions opened for their own pages, or as popups for a web page, each from a tab. */
  const ownWindows = new Map<
    Electron.BrowserWindow,
    { readonly extensionId: string; readonly tabId: string | undefined }
  >();
  const tabs = () => previewTabs().filter(({ guest }) => guest.session === session);
  const tabOf = (guest: Electron.WebContents) => tabs().find((tab) => tab.guest === guest);
  const lastWindow = () => {
    const last = lastPreviewWindow();
    return tabs().some(({ window }) => window === last) ? last : undefined;
  };
  const windowOf = (page: Electron.WebContents) =>
    tabOf(page)?.window ?? [...ownWindows.keys()].find((window) => window.webContents === page);
  const activeIn = (window: Electron.BrowserWindow) => {
    if (ownWindows.has(window)) return window.webContents;
    const active = activePreviewTab(window)?.guest;
    return active?.session === session ? active : undefined;
  };

  /** The tab in use, of this session's; another profile's may be in front of it. */
  const currentTab = () => {
    const window = lastWindow();
    const guest = window && activeIn(window);
    return (guest && tabOf(guest)) ?? tabs()[0];
  };
  /**
   * A page of an extension's own opens web pages as tabs beside the one it came from, and its own
   * pages in windows of their own. In place it goes on only to other pages of that extension; a
   * popup it opened for a web page (`web`) goes on to any, as a sign-in does.
   */
  const follow = (
    page: Electron.WebContents,
    extensionId: string,
    tabId: string | undefined,
    { onOpen, web = false }: { onOpen?: () => void; web?: boolean } = {},
  ) => {
    const open = (url: string) => {
      const tab = tabs().find((each) => each.tabId === tabId) ?? currentTab();
      const extension = session.extensions.getExtension(extensionId);
      if (extension && ownPage(extensionId, url))
        void openOwnWindow(extension, url, undefined, tab).catch(() => undefined);
      else if (tab && isWebPage(url)) host.openPage(tab, url);
      else return;
      onOpen?.();
    };
    page.setWindowOpenHandler(({ url }) => {
      open(url);
      return { action: "deny" };
    });
    page.on("will-navigate", (event) => {
      if (ownPage(extensionId, event.url) || (web && isWebPage(event.url))) return;
      event.preventDefault();
      open(event.url);
    });
  };

  const openOwnWindow = async (
    extension: Electron.Extension,
    url: string,
    size?: { width?: number; height?: number; show?: boolean },
    from = currentTab(),
  ) => {
    const open = [...ownWindows.values()].filter(({ extensionId }) => extensionId === extension.id);
    if (open.length >= OWN_WINDOWS) throw new Error("The extension has too many windows open");
    const parent = from?.window;
    const web = !ownPage(extension.id, url);
    const window = new Electron.BrowserWindow({
      width: size?.width ?? 800,
      height: size?.height ?? 600,
      show: size?.show ?? true,
      title: extension.name,
      autoHideMenuBar: true,
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const { id } = window;
    ownWindows.set(window, { extensionId: extension.id, tabId: from?.tabId });
    const close = () => window.destroy();
    parent?.once("closed", close);
    window.once("closed", () => {
      ownWindows.delete(window);
      windowDetails.delete(id);
      parent?.off("closed", close);
      router.broadcastEvent("windows.onRemoved", id);
    });
    follow(window.webContents, extension.id, from?.tabId, { web });
    if (web) {
      // It has no address bar: the title says whose page this is, not only what the page says.
      window.on("page-title-updated", (event, title) => {
        event.preventDefault();
        window.setTitle(`${URL.parse(window.webContents.getURL())?.host ?? ""} – ${title}`);
      });
      // The extension follows the sign-in by `tabs.onUpdated`, from its first page on.
      announce(window.webContents);
      window.loadURL(url).catch((error: { code?: string }) => {
        if (error.code !== "ERR_ABORTED" && !window.isDestroyed()) window.destroy();
      });
      return window;
    }
    try {
      await window.loadURL(url);
    } catch (error) {
      // A page that went on to another as it loaded is still a page; one that never came is not.
      if ((error as { code?: string }).code !== "ERR_ABORTED") window.destroy();
      throw error;
    }
    return window;
  };

  /**
   * `chrome.identity.launchWebAuthFlow`: a sign-in in a window of its own, until the site sends it
   * back to the address Chrome keeps for the extension. That address is never loaded; it is the
   * answer. Without the person (`interactive: false`) nothing shows, and a page that stays is a no.
   */
  const signIn = async (
    extension: Electron.Extension,
    {
      url,
      interactive = false,
      abortOnLoadForNonInteractive = true,
      timeoutMsForNonInteractive = SILENT_SIGN_IN_MS,
    }: SignIn = {},
  ) => {
    if (typeof url !== "string" || !isWebPage(url)) throw new Error("The sign-in has no web page");
    const window = await openOwnWindow(extension, url, {
      width: 500,
      height: 700,
      show: interactive,
    });
    const page = window.webContents;
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const back = `https://${extension.id}.chromiumapp.org`;
    const arrive = (event: { readonly url: string; preventDefault: () => void }) => {
      if (URL.parse(event.url)?.origin !== back) return;
      event.preventDefault();
      resolve(event.url);
    };
    page.on("will-redirect", arrive);
    page.on("will-navigate", arrive);
    window.once("closed", () => reject(new Error("The user did not approve access.")));
    const refuse = () => reject(new Error("User interaction required."));
    if (!interactive && abortOnLoadForNonInteractive) page.once("did-finish-load", refuse);
    const timer = interactive
      ? undefined
      : // oxlint-disable-next-line effecttsgo/global-timers -- The extension's call runs outside Effect.
        setTimeout(refuse, Math.min(timeoutMsForNonInteractive, SILENT_SIGN_IN_MS));
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      if (!window.isDestroyed()) window.destroy();
    }
  };

  /** Scient opens the tab through its own path; the answer is the page that then appears. */
  const openTab = async (extension: Electron.Extension, url: string | undefined) => {
    const address = new URL(url ?? "about:blank", extension.url).href;
    if (address.startsWith(extension.url)) {
      const window = await openOwnWindow(extension, address);
      return [window.webContents, window] as const;
    }
    const from = currentTab();
    if (!from || !isWebPage(address)) throw new Error("This page can't be opened from here");
    const before = new Set(tabs().map(({ guest }) => guest));
    const { promise, resolve, reject } = Promise.withResolvers<PreviewTab>();
    const stop = watchPreviewTabs(() => {
      // The new tab in front; an agent may open others in the background meanwhile.
      const opened = tabs().find(
        ({ guest, window }) => !before.has(guest) && activeIn(window) === guest,
      );
      if (opened) resolve(opened);
    });
    // oxlint-disable-next-line effecttsgo/global-timers -- The extension's call runs outside Effect.
    const timer = setTimeout(() => reject(new Error("The page did not open")), NEW_TAB_MS);
    host.openPage(from, address);
    try {
      const { guest, window } = await promise;
      return [guest, window] as const;
    } finally {
      stop();
      clearTimeout(timer);
    }
  };

  /**
   * Where a page is among its window's, in the order they came: the library has no place for a
   * tab. One pass over the tabs, since a query asks for each of them.
   */
  const placeOf = (page: Electron.WebContents | undefined) => {
    if (!page) return -1;
    const all = tabs();
    const window = all.find(({ guest }) => guest === page)?.window;
    if (!window) return [...ownWindows.keys()].some((own) => own.webContents === page) ? 0 : -1;
    return all.filter((tab) => tab.window === window).findIndex(({ guest }) => guest === page);
  };
  const library = new ElectronChromeExtensions({
    session,
    requestPermissions: async (extension: Electron.Extension, request: object) =>
      mayHave(extension.manifest as Record<string, unknown>, request),
    // Every account of a tab passes here: an answer, a tab that changed, a message's sender. The
    // library says each tab is selected and none highlighted; in Chrome the one in front is both.
    assignTabDetails: (
      details: { active: boolean; index: number; highlighted: boolean; selected?: boolean },
      page: Electron.WebContents,
    ) => {
      details.index = placeOf(page);
      details.selected = details.active;
      details.highlighted = details.active;
    },
  });
  const { ctx, api } = library as unknown as Internals;
  const { router, store } = ctx;
  checkListenerCalls(router.delegate);

  const pages = () => [
    ...tabs().map(({ guest }) => guest),
    ...[...ownWindows.keys()].map((window) => window.webContents),
  ];
  const view = (get: () => unknown) => ({ get, set: () => {} });
  Object.defineProperties(store, {
    tabs: view(() => new Set(pages())),
    windows: view(() => new Set([...tabs().map(({ window }) => window), ...ownWindows.keys()])),
    lastFocusedWindowId: view(() => lastWindow()?.id),
    tabToWindow: { value: { get: windowOf, set: () => {}, delete: () => {} } },
    windowToActiveTab: { value: { get: activeIn, set: () => {} } },
  });
  // Its own bookkeeping would close or detach what Scient holds.
  Object.assign(store, { addTab: () => {}, removeTab: () => {}, removeWindow: async () => {} });

  // Answers come from the page as it is now. The cache stays the last state told to extensions,
  // which `tabs.onUpdated` compares against.
  const told = store.tabDetailsCache as Map<number, TabDetails>;
  const windowDetails = store.windowDetailsCache as Map<number, unknown>;
  api.tabs.getTabDetails = (page) => {
    const before = told.get(page.id);
    const now = api.tabs.createTabDetails(page);
    if (before) told.set(page.id, before);
    return now;
  };
  answerSenderTabs(session, (id) => {
    const page = pages().find((each) => each.id === id);
    if (page) return withoutPage({ ...api.tabs.getTabDetails(page) });
    // A popup, a background page: a page of an extension's that is in no tab. A web page that is
    // not a tab yet keeps what Electron said of it.
    const other = typeof id === "number" ? Electron.webContents.fromId(id) : undefined;
    return other?.session === session && other.getURL().startsWith("chrome-extension://")
      ? false
      : null;
  });
  const describeWindow = api.windows.createWindowDetails.bind(api.windows);
  api.windows.createWindowDetails = (window) => {
    const details = describeWindow(window);
    if (ownWindows.has(window)) details.type = "popup";
    details.tabs = pages()
      .filter((page) => windowOf(page) === window)
      .map((page) => api.tabs.getTabDetails(page));
    return details;
  };
  api.windows.getWindowDetails = api.windows.createWindowDetails;
  api.tabs.onActivated = () => {};
  api.browserAction.onUpdate = host.onChange;
  // `action.setPopup` takes any address, and a popup's first page asks no one. One that is not the
  // extension's own counts as no popup.
  const popupUrl = api.browserAction.getPopupUrl.bind(api.browserAction);
  api.browserAction.getPopupUrl = (extensionId, tabId) => {
    const url = popupUrl(extensionId, tabId);
    return ownPage(extensionId, url) ? url : undefined;
  };

  const known = new WeakSet<Electron.WebContents>();
  /** Tells extensions of a tab, from now until it is gone. */
  const announce = (guest: Electron.WebContents) => {
    if (known.has(guest)) return;
    known.add(guest);
    store.emit("tab-added", guest);
    const { id } = guest;
    guest.on("did-navigate", () => leave(guest));
    // A page that failed to load took the place of the one before it; a load that was stopped
    // did not.
    guest.on("did-fail-load", () => leave(guest));
    guest.once("destroyed", () => {
      store.emit("tab-removed", id);
      for (const tabs of used.values()) tabs.delete(id);
    });
  };
  /** The tabs each extension was used on, with the site each showed then. */
  const used = new Map<string, Map<number, string>>();
  const use = (
    id: string,
    page: { readonly id: number; readonly url?: string | undefined } | undefined,
  ) => {
    const site = siteOf(page?.url);
    if (!page || !site) return;
    used.set(id, (used.get(id) ?? new Map<number, string>()).set(page.id, site));
  };
  /** The site of the page a tab shows, by the page itself: an error page or a sandboxed one has none. */
  const shown = (guest: Electron.WebContents) => {
    try {
      return siteOf(guest.mainFrame.origin);
    } catch {
      return undefined;
    }
  };
  /** A tab that went on to another site is no longer the one it was used on, even back there. */
  const leave = (guest: Electron.WebContents) => {
    const site = shown(guest);
    for (const tabs of used.values()) if (tabs.get(guest.id) !== site) tabs.delete(guest.id);
  };
  const askerOf = ({ id, manifest }: Electron.Extension): Asker => ({
    manifest: manifest as Record<string, unknown>,
    usedOn: used.get(id) ?? new Map(),
  });

  /** Added or updated by the load that is starting them, and not told yet. */
  const installed = new Map<string, { readonly news: Installed; readonly version: string }>();
  const ownWindow = (id: number) => [...ownWindows.keys()].find((window) => window.id === id);
  const handlers: Record<string, Handler> = {
    "tabs.query": (event, query: WindowQuery & { url?: unknown; title?: unknown } = {}) => {
      const { windows, rest } = splitWindowQuery(query);
      const last = lastWindow()?.id;
      const asker = askerOf(event.extension);
      // Asking by address or title would otherwise tell it which pages are open.
      const byPage = query.url !== undefined || query.title !== undefined;
      return (
        api.tabs
          .query(event, rest)
          .filter(
            ({ id, windowId, url = "" }) =>
              matchesWindowQuery(
                windows,
                windowId,
                last,
                ownWindow(windowId) ? "popup" : "normal",
              ) &&
              (!byPage || seesTab(asker, id, url)),
          )
          // The library numbers the ones it found, whichever they were.
          .map((tab) => ({ ...tab, index: placeOf(pages().find(({ id }) => id === tab.id)) }))
      );
    },
    "tabs.create": async ({ extension }, details: { url?: string } = {}) =>
      api.tabs.getTabDetails((await openTab(extension, details.url))[0]),
    "tabs.update": async (event, first: number | object, second?: object) => {
      const props = { ...(typeof first === "object" ? first : second) } as {
        active?: boolean;
        url?: string;
      };
      const page =
        typeof first === "number" ? pages().find(({ id }) => id === first) : currentTab()?.guest;
      if (!page) return undefined;
      const window = windowOf(page);
      const own = window && ownWindows.get(window);
      if (props.url !== undefined) {
        // The library would load any address, in a tab or in another extension's window.
        const { id, url } = event.extension;
        const address = URL.parse(props.url, url)?.href ?? "";
        if (own ? own.extensionId !== id || !ownPage(id, address) : !isWebPage(address))
          throw new Error("This page can't be opened from here");
        props.url = address;
      }
      if (props.active && own) window?.focus();
      delete props.active;
      return await api.tabs.update(event, page.id, props);
    },
    "tabs.remove": (_event, ids: number | ReadonlyArray<number>) => {
      for (const id of [ids].flat()) {
        const window = [...ownWindows.keys()].find(({ webContents }) => webContents.id === id);
        if (!window) throw new Error("An extension can't close Scient's tabs");
        window.destroy();
      }
    },
    // The library leaves out which kinds of window were asked for.
    "windows.getAll": (_event, query: { windowTypes?: ReadonlyArray<string> } = {}) =>
      [...(store.windows as Set<Electron.BrowserWindow>)]
        .map((window) => api.windows.getWindowDetails(window))
        .filter(({ type }) => query?.windowTypes?.includes(type) ?? true),
    "windows.create": async (
      { extension },
      details: { url?: string | string[]; type?: string; width?: number; height?: number } = {},
    ) => {
      const url = new URL([details.url ?? ""].flat()[0] ?? "", extension.url).href;
      const popup = details.type === "popup" && isWebPage(url);
      if (!url.startsWith(extension.url) && !popup) {
        const [page, window] = await openTab(extension, url);
        // Chrome's new window has the new tab alone; this one has the person's others too.
        return {
          ...api.windows.createWindowDetails(window),
          tabs: [api.tabs.getTabDetails(page)],
        };
      }
      return api.windows.createWindowDetails(await openOwnWindow(extension, url, details));
    },
    "windows.update": (_event, id: number, props: { focused?: boolean } = {}) => {
      const window = ownWindow(id);
      if (props.focused) window?.focus();
      return window && api.windows.createWindowDetails(window);
    },
    "windows.remove": (_event, id: number) => ownWindow(id)?.destroy(),
    // Its worker asks once each time it starts, and is told once.
    "runtime.onInstalled": ({ extension }) => {
      const found = installed.get(extension.id);
      if (!found) return undefined;
      installed.delete(extension.id);
      try {
        noteRan(session, extension.id, found.version);
      } catch (error) {
        host.warn("An extension will hear again that it was installed", error);
      }
      return found.news;
    },
    "runtime.openOptionsPage": async ({ extension }) => {
      const { options_ui: ui, options_page: page } = extension.manifest as {
        options_ui?: { page?: string };
        options_page?: string;
      };
      const path = ui?.page ?? page;
      if (!path) throw new Error("The extension has no options page");
      await openTab(extension, path);
    },
    "identity.launchWebAuthFlow": async ({ extension, type, sender }, details) => {
      // A worker with nothing to do is stopped after half a minute; a person takes longer.
      const busy =
        type === "service-worker" ? (sender as Electron.ServiceWorkerMain).startTask() : undefined;
      try {
        return await signIn(extension, details);
      } finally {
        busy?.end();
      }
    },
    // What Electron gives: all its manifest names, for as long as it is loaded.
    "permissions.contains": ({ extension }, asked: object = {}) =>
      mayHave(extension.manifest as Record<string, unknown>, asked),
    "permissions.getAll": ({ extension }) =>
      grantsOf(extension.manifest as Record<string, unknown>),
    "permissions.remove": () => false,
  };
  for (const [name, handler] of Object.entries(handlers)) router.handle(name, handler);
  const withdrawn = [
    // Its toolbar element's own entry points, which ask for no extension.
    ...["getState", "activate", "addObserver", "removeObserver"].map(
      (name) => `browserAction.${name}`,
    ),
    // Desktop apps: it never ends the ones it starts for a single message, nor with the extension.
    ...["connectNative", "disconnectNative", "sendNativeMessage"].map((name) => `runtime.${name}`),
    // Manifest V2's; the current one is Electron's own, which checks the page's site.
    "tabs.insertCSS",
  ];
  for (const name of withdrawn) router.handlers.delete(name);

  // The library takes a caller's word for which extension it is, and checks no permission
  // (`access.ts`). A call comes from that extension's own page or worker, and gets what its
  // manifest allows; so does every event.
  const onMessage = router.onExtensionMessage.bind(router);
  router.onExtensionMessage = async (event, extensionId, name, ...args) => {
    const extension = isFrom(event, extensionId)
      ? session.extensions.getExtension(extensionId)
      : null;
    if (!extension) throw new Error("Unknown extension");
    const refused = refusal(askerOf(extension), name, args);
    if (refused) throw new Error(`${name}: ${refused}`);
    const answer = await onMessage(event, extensionId, name, ...args);
    return answerFor(askerOf(extension), name, answer);
  };
  const addListener = router.addListener.bind(router);
  // A page's events go to the window it is the main page of, so that page must be the extension's:
  // when it asks, and still when each event is sent.
  const hears = ({ type, extensionId, host }: Listener) =>
    type !== "frame" || (!!host && !host.isDestroyed() && ownPage(extensionId, host.getURL()));
  router.addListener = (listener, extensionId, name) => {
    if (hears(listener) && session.extensions.getExtension(extensionId))
      addListener(listener, extensionId, name);
  };
  /** While a press of the toolbar button is carried out: the library sends the same event without one. */
  let pressing = false;
  const sendEvent = router.sendEvent.bind(router);
  router.sendEvent = (target, name, ...args) => {
    // `action.openPopup()` of an extension without a popup is no press of its button.
    if (name === "browserAction.onClicked" && !pressing) return;
    router.filterListeners(hears);
    const listening = (router.listeners.get(name) ?? []).map(({ extensionId }) => extensionId);
    for (const id of new Set(target ? [target] : listening)) {
      const extension = session.extensions.getExtension(id);
      if (!extension) continue;
      // A choice of its menu item is the person using it on that tab; `activate` has the button's.
      if (name === "contextMenus.onClicked") use(id, args[1] as TabDetails | undefined);
      const heard = eventFor(askerOf(extension), name, args);
      if (heard) sendEvent(id, name, ...heard);
    }
  };
  /** Pressing the button closes its open popup first, by taking the focus: that press is a close. */
  let closed = { id: "", tabId: "", at: 0 };
  let opening = { id: "", tabId: "", at: 0 };
  library.on("browser-action-popup-created", (popup: Popup) => {
    const from = opening;
    const window = popup.browserWindow;
    if (!window) return;
    follow(window.webContents, popup.extensionId, from.tabId, { onOpen: () => window.close() });
    window.once("closed", () => {
      closed = { id: popup.extensionId, tabId: from.tabId, at: performance.now() };
    });
  });

  let activeId: number | undefined;
  let lastId: number | undefined;
  const sync = () => {
    for (const { guest } of tabs()) announce(guest);
    const window = lastWindow();
    const active = window && activeIn(window);
    if (window?.id !== lastId) router.broadcastEvent("windows.onFocusChanged", window?.id ?? -1);
    if (active && active.id !== activeId)
      router.broadcastEvent("tabs.onActivated", { tabId: active.id, windowId: window.id });
    if (active?.id !== activeId) host.onChange();
    lastId = window?.id;
    activeId = active?.id;
  };
  sync();
  const unwatch = watchPreviewTabs(sync);

  const preloads = ["frame", "service-worker"] as const;
  const usePreloads = () => {
    for (const type of preloads)
      session.registerPreloadScript({
        id: `scient-extension-${type}`,
        type,
        filePath: host.preloadPath,
        includeGlobs: ["chrome-extension://*/*"],
      });
  };
  const dropPreloads = () => {
    for (const type of preloads) session.unregisterPreloadScript(`scient-extension-${type}`);
  };
  /** Scient's own extension here, while the session's extensions answer its requests. */
  let rules: { readonly id: string; readonly stop: () => void } | undefined;
  const added = () => session.extensions.getAllExtensions().filter(({ id }) => id !== rules?.id);
  const answerRequests = async () => {
    if (rules) return;
    const { id } = await session.extensions.loadExtension(await writeRulesExtension(host.stateDir));
    try {
      const stop = await answerWithRules(
        session,
        async (given) => {
          await setRequestRules(session, id, given);
        },
        (cause) => {
          // Scient's listeners answer again; the next extension to load here tries anew.
          if (rules?.id !== id) return;
          rules = undefined;
          session.extensions.removeExtension(id);
          host.warn("Extensions stopped answering this profile's requests", cause);
        },
      );
      rules = { id, stop };
    } catch (error) {
      session.extensions.removeExtension(id);
      throw error;
    }
  };
  const stopAnsweringRequests = () => {
    if (!rules) return;
    rules.stop();
    session.extensions.removeExtension(rules.id);
    rules = undefined;
  };
  /** Before the first extension loads here, and after the last has gone. */
  const begin = () => usePreloads();
  /** Without it the extensions still run; only what they do with requests is lost. */
  const tryRequests = () =>
    answerRequests().catch((error: unknown) =>
      host.warn("Extensions can't answer this profile's requests", error),
    );
  const end = () => {
    dropPreloads();
    stopAnsweringRequests();
  };
  const closeOwn = (id: string) => {
    used.delete(id);
    api.browserAction.popup?.destroy();
    api.browserAction.popup = undefined;
    for (const [window, { extensionId }] of ownWindows) if (extensionId === id) window.destroy();
  };

  return {
    /** Loads an unpacked extension; its id must be the expected one. */
    async load(id: string, folder: string) {
      if (session.extensions.getExtension(id)) return;
      if (added().length === 0) begin();
      await tryRequests();
      // Known before it loads: its worker asks as it starts. A copy's folder is named by its version.
      const version = NodePath.basename(folder);
      const news = newlyInstalled(session, id, version);
      if (news) installed.set(id, { news, version });
      try {
        const loaded = await session.extensions.loadExtension(folder);
        if (loaded.id === id) return;
        session.extensions.removeExtension(loaded.id);
        throw new Error("The package has another identity");
      } catch (error) {
        installed.delete(id);
        if (added().length === 0) end();
        throw error;
      }
    },
    unload(id: string) {
      if (!session.extensions.getExtension(id)) return;
      closeOwn(id);
      installed.delete(id);
      session.extensions.removeExtension(id);
      if (added().length === 0) end();
    },
    /** Its session will not be used again. */
    dispose() {
      unwatch();
      stopAnsweringRequests();
    },
    /** Empties the storage a loaded extension keeps for itself, from a page of its own. */
    async clearStorage(id: string) {
      await inExtensionPage(
        session,
        id,
        "manifest.json",
        "Promise.all([chrome.storage?.local?.clear(), chrome.storage?.sync?.clear()]).then(() => true)",
      );
    },
    /** The toolbar button as a tab shows it. */
    async action(id: string, guest?: Electron.WebContents) {
      const details = api.browserAction.actionMap.get(id);
      if (!details) return undefined;
      const { tabs: byTab, ...shared } = details;
      const { title, text, color } = { ...shared, ...(guest && byTab[guest.id]) };
      const drawn = async (tab: number | "") => {
        const image = api.browserAction.handleCRXRequest({
          url: `crx://extension-icon/${id}/32/2?tabId=${tab}`,
        });
        return image.ok ? Buffer.from(await image.arrayBuffer()) : undefined;
      };
      // A tab's own icon that can't be drawn leaves the one every tab has. The library answers
      // one it can't read with a picture of no bytes.
      const own = await drawn(guest?.id ?? "");
      const bytes = own?.length || !guest ? own : await drawn("");
      const icon = bytes?.length ? bytes.toString("base64") : undefined;
      const badgeColor = cssColor(color);
      return {
        ...(title ? { title } : {}),
        ...(text ? { badge: text } : {}),
        ...(badgeColor ? { badgeColor } : {}),
        ...(icon ? { icon: `data:image/png;base64,${icon}` } : {}),
      } satisfies DesktopBrowserExtensionAction;
    },
    /** A press of the toolbar button: its popup opens under it, or closes. */
    activate(id: string, tab: PreviewTab, anchorRect: Electron.Rectangle) {
      if (tab.guest.session !== session || !session.extensions.getExtension(id)) return;
      const { tabId } = tab;
      const again = closed.id === id && closed.tabId === tabId;
      if (again && performance.now() - closed.at < POPUP_CLOSE_MS) return;
      const popup = api.browserAction.popup;
      if (popup?.browserWindow && !popup.browserWindow.isVisible()) {
        // Still loading: a second press would close it before it was ever seen.
        const same = opening.id === id && opening.tabId === tabId;
        if (same && performance.now() - opening.at < POPUP_LOAD_MS) return;
        popup.destroy();
        api.browserAction.popup = undefined;
      }
      opening = { id, tabId, at: performance.now() };
      use(id, { id: tab.guest.id, url: shown(tab.guest) });
      // The library measures from the window's outer corner, which a maximized window on Windows
      // has off the screen; the button's place is the page's.
      const outer = tab.window.getBounds();
      const inner = tab.window.getContentBounds();
      const anchor = {
        ...anchorRect,
        x: anchorRect.x + inner.x - outer.x,
        y: anchorRect.y + inner.y - outer.y - (outer.height - inner.height),
      };
      pressing = true;
      try {
        api.browserAction.activateClick({
          extensionId: id,
          tabId: tab.guest.id,
          anchorRect: anchor,
        });
      } finally {
        pressing = false;
      }
    },
  };
}

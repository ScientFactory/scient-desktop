import type { BrowserWindowConstructorOptions, Session, WebContents } from "electron";

/** The part of a `BrowserWindow` a hidden render uses; tests pass fakes. */
export interface IsolatedRenderWindow {
  readonly loadURL: (url: string) => Promise<unknown>;
  readonly destroy: () => void;
  readonly isDestroyed: () => boolean;
  readonly webContents: WebContents;
}

export interface IsolatedRenderWindowOptions {
  readonly createWindow: (options: BrowserWindowConstructorOptions) => IsolatedRenderWindow;
  readonly partition: string;
  readonly width: number;
  readonly height: number;
  /** Runs on the new window's session before any isolation hook is installed. */
  readonly prepareSession?: (session: Session) => void;
  /** Whether a request may load; each refused one is counted. */
  readonly isRequestAllowed: (url: string) => boolean;
  /** Whether a navigation or redirect may proceed; each refused one is counted. */
  readonly isNavigationAllowed: (url: string) => boolean;
}

/**
 * Opens a hidden, sandboxed window that denies permissions, popups, downloads
 * and webviews, and counts the requests and navigations it blocks. `cleanup`
 * removes those hooks, destroys the window and clears its session.
 */
export function openIsolatedRenderWindow(options: IsolatedRenderWindowOptions) {
  const window = options.createWindow({
    show: false,
    width: options.width,
    height: options.height,
    backgroundColor: "#ffffff",
    webPreferences: {
      partition: options.partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      backgroundThrottling: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      spellcheck: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  const browserSession = window.webContents.session;
  options.prepareSession?.(browserSession);
  const blockedRequests = { count: 0 };
  const blockEscapingRequest = (
    details: Electron.OnBeforeRequestListenerDetails,
    callback: (response: Electron.CallbackResponse) => void,
  ) => {
    const allowed = options.isRequestAllowed(details.url);
    if (!allowed) blockedRequests.count += 1;
    callback({ cancel: !allowed });
  };
  const preventNavigation = (event: Electron.Event, url: string) => {
    if (!options.isNavigationAllowed(url)) {
      blockedRequests.count += 1;
      event.preventDefault();
    }
  };
  const preventDefault = (event: Electron.Event) => event.preventDefault();
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browserSession.setPermissionCheckHandler(() => false);
  browserSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, blockEscapingRequest);
  browserSession.on("will-download", preventDefault);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", preventNavigation);
  window.webContents.on("will-redirect", preventNavigation);
  window.webContents.on("will-attach-webview", preventDefault);
  return {
    window,
    blockedRequests,
    cleanup: async () => {
      window.webContents.off("will-navigate", preventNavigation);
      window.webContents.off("will-redirect", preventNavigation);
      window.webContents.off("will-attach-webview", preventDefault);
      browserSession.off("will-download", preventDefault);
      browserSession.webRequest.onBeforeRequest(null);
      browserSession.setPermissionRequestHandler(null);
      browserSession.setPermissionCheckHandler(null);
      if (!window.isDestroyed()) window.destroy();
      await Promise.allSettled([browserSession.clearCache(), browserSession.clearStorageData()]);
    },
  };
}

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as Electron from "electron";
import { previewOwner } from "../scient/multiWindow/previewHostWindows.ts";
import { msg } from "gt-i18n";

import type { DesktopSnapShotEvent } from "@t3tools/contracts/ipc";
import type { DatabaseMigrationProgress } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopClerk from "../app/DesktopClerk.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import { writeClipboardPng } from "../electron/ElectronClipboard.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import { getDesktopOrigin, getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  MENU_ACTION_CHANNEL,
  QUIT_SHORTCUT_CHANNEL,
  SNAP_SHOT_EVENT_CHANNEL,
  SYSTEM_RESUME_CHANNEL,
  TRACKPAD_SCROLL_BEGIN_CHANNEL,
  TRACKPAD_SCROLL_END_CHANNEL,
  WINDOW_FULLSCREEN_STATE_CHANNEL,
  WINDOW_HIDDEN_STATE_CHANNEL,
} from "../ipc/channels.ts";
import {
  PASSKEY_BRIDGE_ARGUMENT,
  PRIMARY_PASTE_DISABLED_ARGUMENT,
} from "../preview/GuestProtocol.ts";
import { trackHostComposition } from "../preview/GuestInput.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as WslImagePaste from "./WslImagePaste.ts";
import { makeAltMenuTap } from "./AltMenuTap.ts";
import { linuxTrayHostAvailable } from "./LinuxTrayHost.ts";
import { watchMacKeyHold } from "./MacKeyHold.ts";
import { makeStrayMacMouseMoveCheck } from "./StrayMacMouseMove.ts";
import { makeQuitShortcutHandler } from "./QuitHold.ts";
import { DesktopTelemetryPublisher } from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopRestartTiming from "../app/DesktopRestartTiming.ts";
// SCIENT-FORK:START — startup timing and background running, reported through the analytics path.
import * as DesktopStartupTiming from "../scient/startupTiming/DesktopStartupTiming.ts";
import * as DesktopUpdateCoordinator from "../scient/updateCoordination/DesktopUpdateCoordinator.ts";
import type { QuietRelaunchWindowMode } from "../scient/updateCoordination/session.ts";
import * as DesktopBackgroundFacts from "../scient/backgroundRunning/DesktopBackgroundFacts.ts";
import * as DesktopUpdateFacts from "../scient/updateOutcomes/DesktopUpdateFacts.ts";
import {
  clearAwaitingFirstReveal,
  isAwaitingFirstReveal,
  markAwaitingFirstReveal,
} from "../scient/backgroundRunning/firstReveal.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — the startup splash names WSL only while the primary backend uses it.
import { startupSplashLabel } from "../scient/startupSplash/startupSplashLabel.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — near-full default size and one-time size updates for older profiles.
import { applyOneTimeMainWindowSizing, nearFullMainWindowSize } from "./scientMainWindowSizing.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — several app windows share one desktop process.
import {
  ActivationWindow,
  type AppWindowOptions,
  additionalWindowBounds,
  appWindowUrl,
  parseAppWindowRoute,
} from "../scient/multiWindow/appWindows.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — spelling suggestions and languages in the context menu.
import { spellingMenuItems } from "../scient/spelling/ipc.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Browser: Chromium's eye in a tab's password boxes.
import { BROWSER_TAB_BLINK_FEATURES } from "../scient/browser/passwordReveal.ts";
// SCIENT-FORK:END
import { copyContextMenuImage } from "./ContextMenuImage.ts";
import { installMainWindowRemoteRequestHeaderPolicy } from "./RemoteRequestHeaders.ts";
// SCIENT-FORK: no SpellCheckerLanguages import; Scient's configureSpelling sets the languages.
// SCIENT-FORK:START — macOS can mirror the window buttons while the app runs in English.
import { detectMirroredMacosWindowButtons, macosCloseButtonX } from "./scientMacosWindowButtons.ts";
// SCIENT-FORK:END
import { holdBackgroundThrottlingOff } from "./backgroundThrottling.ts";
import { renderHtml } from "../DesktopHtml.ts";
import connectingTemplate from "./connecting.html?raw";

const WINDOWS_TITLEBAR_HEIGHT = 40;

class ContextMenuImageCopyError extends Schema.TaggedError<ContextMenuImageCopyError>()(
  "ContextMenuImageCopyError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not copy the context-menu image.";
  }
}
// Match --workspace-topbar-height in apps/web/src/index.css; native macOS buttons stay 14 points at any zoom.
const WORKSPACE_TOPBAR_HEIGHT = 52;
const MACOS_WINDOW_BUTTON_RADIUS = 7;

function parseMailtoAddress(rawUrl: string): Option.Option<string> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return Option.none();
  }
  if (url.protocol !== "mailto:" || url.pathname === "") return Option.none();
  try {
    return Option.some(decodeURIComponent(url.pathname));
  } catch {
    return Option.some(url.pathname);
  }
}

const altMenus = new WeakMap<Electron.WebContents, ReturnType<typeof makeAltMenuTap>>();
// SCIENT-FORK:START — each app window's quit shortcut, for the Browser pages it now shows.
const quitShortcutHandlers = new WeakMap<
  Electron.WebContents,
  ReturnType<typeof makeQuitShortcutHandler>
>();
// SCIENT-FORK:END
function syncMacosWindowButtons(window: Electron.BrowserWindow): void {
  if (window.isDestroyed() || window.isFullScreen()) return;
  window.setWindowButtonPosition({
    x: macosCloseButtonX(), // SCIENT-FORK: 16 unless macOS mirrors the buttons.
    y: Math.round(
      (WORKSPACE_TOPBAR_HEIGHT * window.webContents.getZoomFactor()) / 2 -
        MACOS_WINDOW_BUTTON_RADIUS,
    ),
  });
}

const TITLEBAR_COLOR = "#01000000"; // #00000000 does not work correctly on Linux
const TITLEBAR_LIGHT_SYMBOL_COLOR = "#1f2937";
const TITLEBAR_DARK_SYMBOL_COLOR = "#f8fafc";
const MAIN_WINDOW_BOUNDS_PERSIST_DEBOUNCE_MS = 500;
// Wide enough for the right panel to sit beside the chat instead of opening as a sheet.
const THREAD_POPOUT_SIZE = { width: 1080, height: 800 } as const;
const THREAD_POPOUT_CASCADE_PX = 28;
const DEVELOPMENT_LOAD_RETRY_DELAYS_MS = [100, 250, 500, 1_000, 2_000] as const;
const RENDERER_RECOVERY_RELOAD_DELAY_MS = 500;
const RENDERER_RECOVERY_MAX_ATTEMPTS = 3;
const RENDERER_RECOVERY_WINDOW_MS = 60_000;
const DEVELOPMENT_RETRYABLE_LOAD_ERROR_CODES = new Set([-2, -7, -9, -102, -105, -106, -118]);

type WindowTitleBarOptions = Pick<
  Electron.BrowserWindowConstructorOptions,
  "titleBarOverlay" | "titleBarStyle" | "trafficLightPosition"
>;

type DesktopWindowRuntimeServices =
  | DesktopEnvironment.DesktopEnvironment
  | DesktopState.DesktopState
  | DesktopAssets.DesktopAssets
  | DesktopAppSettings.DesktopAppSettings
  | DesktopClientSettings.DesktopClientSettings
  | ElectronApp.ElectronApp
  | ElectronMenu.ElectronMenu
  | ElectronShell.ElectronShell
  | ElectronTheme.ElectronTheme
  | ElectronWindow.ElectronWindow
  | DesktopRendererHistory.DesktopRendererHistory
  | PreviewManager.PreviewManager;

export type DesktopWindowError =
  | ElectronWindow.ElectronWindowCreateError
  | PreviewManager.PreviewManagerError;

export type MainWindowZoomDirection = "in" | "out" | "reset";
export type MainWindowContentsCommand = "reload" | "forceReload" | "toggleDevTools";

export class DesktopWindow extends Context.Service<
  DesktopWindow,
  {
    readonly createMain: Effect.Effect<Electron.BrowserWindow, DesktopWindowError>;
    readonly ensureMain: Effect.Effect<Electron.BrowserWindow, DesktopWindowError>;
    readonly revealOrCreateMain: Effect.Effect<Electron.BrowserWindow, DesktopWindowError>;
    readonly activate: Effect.Effect<void, DesktopWindowError>;
    readonly createMainIfBackendReady: Effect.Effect<void, DesktopWindowError>;
    readonly showConnectingSplash: Effect.Effect<void>;
    readonly handleBackendReady: (httpBaseUrl: URL) => Effect.Effect<void, DesktopWindowError>;
    readonly handleBackendNotReady: Effect.Effect<void>;
    // SCIENT-FORK:START — preserve hidden/minimized/windowless state on quiet update relaunch.
    readonly setQuietRelaunchMode: (mode: QuietRelaunchWindowMode | null) => Effect.Effect<void>;
    // SCIENT-FORK:END
    readonly flushMainWindowBounds: Effect.Effect<void>;
    readonly prepareCaptureReveal: Effect.Effect<void>;
    /** Brings forward the window a capture goes to: the working thread pop-out, or the main window. */
    readonly activateForCapture: Effect.Effect<void, DesktopWindowError>;
    readonly dispatchMenuAction: (
      action: string,
      options?: { readonly reveal?: boolean },
    ) => Effect.Effect<void, DesktopWindowError>;
    readonly dispatchSnapShotEvent: (
      event: DesktopSnapShotEvent,
    ) => Effect.Effect<void, DesktopWindowError>;
    // Electron zoom roles target focused guests; zoomMain must always target the app.
    readonly zoomMain: (direction: MainWindowZoomDirection) => Effect.Effect<void>;
    /** Lets the app's next `window.open("about:blank", name)` become a thread pop-out window. */
    // SCIENT-FORK:START — each app window's page names its own pop-outs, so the owner scopes the name.
    readonly allowThreadPopout: (name: string, ownerWebContentsId: number) => Effect.Effect<void>;
    readonly revealThreadPopout: (name: string, ownerWebContentsId: number) => Effect.Effect<void>;
    // SCIENT-FORK:END
    readonly threadPopout: (
      name: string,
      ownerWebContentsId: number,
    ) => Effect.Effect<Option.Option<Electron.BrowserWindow>>;
    /** The thread pop-out the user last worked in, unless that was the main window. */
    readonly workingThreadPopout: Effect.Effect<Option.Option<Electron.BrowserWindow>>;
    readonly runMainContentsCommand: (
      command: MainWindowContentsCommand,
    ) => Effect.Effect<void, DesktopWindowError>;
    readonly syncAppearance: Effect.Effect<void>;
    // SCIENT-FORK:START — several app windows share one desktop process.
    /**
     * Opens another app window beside the current one, or under the pointer with `atCursor`,
     * at `route` when it is an app route.
     */
    readonly openNewWindow: (
      route?: string,
      options?: {
        readonly atCursor?: boolean | undefined;
        readonly dropPoint?: Electron.Point | undefined;
      },
    ) => Effect.Effect<boolean, DesktopWindowError>;
    // SCIENT-FORK:END
  }
>()("@t3tools/desktop/window/DesktopWindow") {}

const { logInfo: logWindowInfo, logWarning: logWindowWarning } =
  makeComponentLogger("desktop-window");

function getIconOption(
  iconPaths: DesktopAssets.DesktopIconPaths,
  platform: NodeJS.Platform,
): { icon: string } | Record<string, never> {
  if (platform === "darwin") return {};
  const ext = platform === "win32" ? "ico" : "png";
  return Option.match(iconPaths[ext], {
    onNone: () => ({}),
    onSome: (icon) => ({ icon }),
  });
}

function getInitialWindowBackgroundColor(shouldUseDarkColors: boolean): string {
  return shouldUseDarkColors ? "#000000" : "#ffffff";
}

type DisplayBounds = Pick<Electron.Rectangle, "x" | "y" | "width" | "height">;

// A window snapped to a display edge can be reported 1px past that edge.
const SAVED_BOUNDS_EDGE_TOLERANCE_PX = 1;

function windowFitsWithinDisplay(
  windowBounds: DesktopAppSettings.DesktopWindowBounds,
  displayBounds: DisplayBounds,
): boolean {
  const tolerance = SAVED_BOUNDS_EDGE_TOLERANCE_PX;
  return (
    windowBounds.x >= displayBounds.x - tolerance &&
    windowBounds.y >= displayBounds.y - tolerance &&
    windowBounds.x + windowBounds.width <= displayBounds.x + displayBounds.width + tolerance &&
    windowBounds.y + windowBounds.height <= displayBounds.y + displayBounds.height + tolerance
  );
}

function overlapArea(left: DisplayBounds, right: DisplayBounds): number {
  const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
  const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function displayMatching<Display extends DisplayBounds>(
  bounds: DisplayBounds,
  displays: readonly Display[],
): Display | undefined {
  let match: Display | undefined;
  let matchArea = 0;
  for (const display of displays) {
    const area = overlapArea(bounds, display);
    if (area > matchArea) {
      match = display;
      matchArea = area;
    }
  }
  return match;
}

// Normal bounds of a maximized window can sit on, or straddle into, another display than the window.
function normalBoundsOnWindowDisplay(
  normalBounds: DisplayBounds,
  windowBounds: DisplayBounds,
  displays: readonly DisplayBounds[],
): DisplayBounds {
  const target = displayMatching(windowBounds, displays);
  if (target === undefined || windowFitsWithinDisplay(normalBounds, target)) {
    return normalBounds;
  }
  const source = displayMatching(normalBounds, displays) ?? target;
  const width = Math.min(normalBounds.width, target.width);
  const height = Math.min(normalBounds.height, target.height);
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
  return {
    x: clamp(target.x + normalBounds.x - source.x, target.x, target.x + target.width - width),
    y: clamp(target.y + normalBounds.y - source.y, target.y, target.y + target.height - height),
    width,
    height,
  };
}

// Every pop-out opens at the same default place, where it would hide the one before it.
// A step away from one pop-out must not fully cover a smaller one either.
function cascadedPopoutBounds(
  bounds: DisplayBounds,
  openPopouts: readonly DisplayBounds[],
  workArea: DisplayBounds,
): DisplayBounds {
  let { x, y } = bounds;
  const coversPopout = () =>
    openPopouts.some(
      (open) =>
        (Math.abs(open.x - x) < THREAD_POPOUT_CASCADE_PX &&
          Math.abs(open.y - y) < THREAD_POPOUT_CASCADE_PX) ||
        (open.x >= x &&
          open.y >= y &&
          open.x + open.width <= x + bounds.width &&
          open.y + open.height <= y + bounds.height),
    );
  const tried = new Set<string>();
  while (coversPopout()) {
    const position = `${x},${y}`;
    // Wrapped back to a place already tried, so no step finds a free one.
    if (tried.has(position)) return bounds;
    tried.add(position);
    x += THREAD_POPOUT_CASCADE_PX;
    y += THREAD_POPOUT_CASCADE_PX;
    if (x + bounds.width > workArea.x + workArea.width) x = workArea.x;
    if (y + bounds.height > workArea.y + workArea.height) y = workArea.y;
  }
  return { ...bounds, x, y };
}

function readDisplayBoundsOrEmpty(): readonly (DisplayBounds & Pick<Electron.Display, "id">)[] {
  try {
    return Electron.screen.getAllDisplays().map(({ bounds, id }) => ({ ...bounds, id }));
  } catch {
    return [];
  }
}

// SCIENT-FORK:START — shared with scientMainWindowSizing.ts instead of copied there.
export type { DisplayBounds };
export { windowFitsWithinDisplay };
// SCIENT-FORK:END

function windowBoundsEqual(
  left: DesktopAppSettings.DesktopWindowBounds,
  right: DesktopAppSettings.DesktopWindowBounds,
): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

type WindowState = {
  readonly bounds: DesktopAppSettings.DesktopWindowBounds;
  readonly isMaximized: boolean;
  /** Known only while the window is maximized or fullscreen. */
  readonly displayId?: number | undefined;
};

export function resolveInitialMainWindowBounds(
  persistedBounds: DesktopAppSettings.DesktopWindowBounds | null,
  displays: readonly DisplayBounds[],
  defaultWorkArea?: DisplayBounds,
): DesktopAppSettings.DesktopWindowBounds | { readonly width: number; readonly height: number } {
  if (
    persistedBounds !== null &&
    displays.some((display) => windowFitsWithinDisplay(persistedBounds, display))
  ) {
    return persistedBounds;
  }
  // SCIENT-FORK:START — open near full size on the primary display's work area.
  if (defaultWorkArea === undefined) {
    return DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE;
  }
  return nearFullMainWindowSize(defaultWorkArea);
  // SCIENT-FORK:END
}

function restoredOnAnotherDisplay(
  previousBounds: DisplayBounds,
  currentBounds: DisplayBounds,
  displays: readonly DisplayBounds[],
): boolean {
  const previousDisplay = displayMatching(previousBounds, displays);
  return (
    previousDisplay !== undefined &&
    windowFitsWithinDisplay(previousBounds, previousDisplay) &&
    displayMatching(currentBounds, displays) !== previousDisplay
  );
}

// Remembers the last state seen while the window was not minimized.
function makeWindowStateReader(
  window: Electron.BrowserWindow,
  initialState: WindowState | null,
): () => WindowState | null {
  let lastState = initialState;
  return () => {
    if (window.isDestroyed()) {
      return null;
    }
    // Minimized windows report stale state on some platforms (macOS: not maximized, the
    // pre-move normal frame; Windows: -32000), so they keep the state seen before minimizing.
    if (window.isMinimized()) {
      return lastState;
    }
    const isMaximized = window.isMaximized();
    let bounds = window.getBounds();
    let displayId: number | undefined;
    if (window.isFullScreen() || isMaximized) {
      const displays = readDisplayBoundsOrEmpty();
      displayId = displayMatching(bounds, displays)?.id;
      bounds = normalBoundsOnWindowDisplay(window.getNormalBounds(), bounds, displays);
    }
    const normalizedBounds = DesktopAppSettings.normalizeMainWindowBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });
    lastState =
      normalizedBounds === null ? null : { bounds: normalizedBounds, isMaximized, displayId };
    return lastState;
  };
}

// Windows can restore a hidden-titlebar window onto the primary display, and emits move there
// before restore, so the state to return to is captured at minimize.
function returnToDisplayAfterRestore(
  window: Electron.BrowserWindow,
  readState: () => WindowState | null,
): void {
  let minimizedState: WindowState | null = null;
  const returnToDisplay = () => {
    const previous = minimizedState;
    minimizedState = null;
    if (
      previous === null ||
      window.isDestroyed() ||
      window.isMinimized() ||
      window.isFullScreen() ||
      !restoredOnAnotherDisplay(previous.bounds, window.getBounds(), readDisplayBoundsOrEmpty())
    ) {
      return;
    }
    if (window.isMaximized()) window.unmaximize();
    window.setBounds(previous.bounds);
    if (previous.isMaximized) window.maximize();
  };
  window.on("minimize", () => {
    minimizedState = readState();
  });
  window.on("restore", () => {
    // Electron drops setBounds on a maximized window while it is still emitting restore.
    setImmediate(returnToDisplay);
  });
}

// macOS can un-maximize a window to a frame from a display that was removed meanwhile. A window whose
// own display is still connected returns to where the user left it, so its frame is kept.
function fitUnmaximizedWindowAfterDisplayRemoval(
  window: Electron.BrowserWindow,
  readDisplayId: () => number | undefined,
): void {
  let maximizedDisplayId: number | undefined;
  const isDisplayConnected = (id: number) =>
    readDisplayBoundsOrEmpty().some((display) => display.id === id);
  window.on("maximize", () => {
    // Losing its display can emit maximize again, on the display macOS moved the window to.
    if (maximizedDisplayId === undefined || isDisplayConnected(maximizedDisplayId)) {
      maximizedDisplayId = readDisplayId();
    }
  });
  window.on("unmaximize", () => {
    const displayId = maximizedDisplayId;
    maximizedDisplayId = undefined;
    if (displayId !== undefined && isDisplayConnected(displayId)) return;
    const bounds = window.getBounds();
    const { workArea } = Electron.screen.getDisplayMatching(bounds);
    const fitted = normalBoundsOnWindowDisplay(bounds, workArea, [workArea]);
    if (!windowBoundsEqual(fitted, bounds)) window.setBounds(fitted);
  });
}

function buildConnectingSplashDataUrl(
  shouldUseDarkColors: boolean,
  progress: DatabaseMigrationProgress | null,
  // SCIENT-FORK:START — Scient's label for a primary backend that isn't WSL; null keeps T3's.
  startingLabel: string | null,
  // SCIENT-FORK:END
): string {
  const background = getInitialWindowBackgroundColor(shouldUseDarkColors);
  const label = shouldUseDarkColors ? "#9ca3af" : "#6b7280";
  const accent = shouldUseDarkColors ? "#f8fafc" : "#1f2937";
  const track = shouldUseDarkColors ? "rgba(248,250,252,0.18)" : "rgba(31,41,55,0.18)";
  // SCIENT-FORK:START — name WSL only while the primary backend uses it.
  const message = progress
    ? `Finishing update · step ${progress.current} of ${progress.total}<br><span${progress.long ? "" : ' style="visibility:hidden"'}>This step can take a while.</span>`
    : (startingLabel ?? "Connecting to WSL…");
  // SCIENT-FORK:END
  const html = renderHtml(connectingTemplate, { background, label, accent, track, message });
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export function isSameOriginRendererNavigation(input: {
  readonly applicationUrl: string;
  readonly navigationUrl: string;
}): boolean {
  try {
    const applicationUrl = new URL(input.applicationUrl);
    const navigationUrl = new URL(input.navigationUrl);
    // Node serializes custom-scheme origins as "null", even for different hosts and schemes.
    return (
      applicationUrl.host !== "" &&
      navigationUrl.protocol === applicationUrl.protocol &&
      navigationUrl.host === applicationUrl.host
    );
  } catch {
    return false;
  }
}

function isRetryableDevelopmentRendererLoadFailure(input: {
  readonly applicationUrl: string;
  readonly errorCode: number;
  readonly isMainFrame: boolean;
  readonly validatedUrl: string;
}): boolean {
  return (
    input.isMainFrame &&
    DEVELOPMENT_RETRYABLE_LOAD_ERROR_CODES.has(input.errorCode) &&
    isSameOriginRendererNavigation({
      applicationUrl: input.applicationUrl,
      navigationUrl: input.validatedUrl,
    })
  );
}

function concealPendingQuitWindow(
  window: Pick<
    Electron.BrowserWindow,
    "isDestroyed" | "isFullScreen" | "setFullScreen" | "setOpacity"
  >,
): void {
  if (window.isDestroyed()) return;
  if (window.isFullScreen()) {
    window.setFullScreen(false);
  }
  // Linux lacks Electron window opacity; release-gated quits remain visible there.
  window.setOpacity(0);
}

function getWindowTitleBarOptions(
  shouldUseDarkColors: boolean,
  platform: NodeJS.Platform,
): WindowTitleBarOptions {
  if (platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      // Reports where macOS put the buttons (left, or right in a right-to-left locale) to the page.
      titleBarOverlay: true,
      trafficLightPosition: {
        x: macosCloseButtonX(), // SCIENT-FORK: 16 unless macOS mirrors the buttons.
        y: WORKSPACE_TOPBAR_HEIGHT / 2 - MACOS_WINDOW_BUTTON_RADIUS,
      },
    };
  }

  return {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: TITLEBAR_COLOR,
      height: platform === "win32" ? WINDOWS_TITLEBAR_HEIGHT : WORKSPACE_TOPBAR_HEIGHT,
      symbolColor: shouldUseDarkColors ? TITLEBAR_DARK_SYMBOL_COLOR : TITLEBAR_LIGHT_SYMBOL_COLOR,
    },
  };
}

function syncWindowAppearance(
  window: Electron.BrowserWindow,
  hasTitleBarOverlay: boolean,
  shouldUseDarkColors: boolean,
  platform: NodeJS.Platform,
): Effect.Effect<void> {
  return Effect.sync(() => {
    if (window.isDestroyed()) {
      return;
    }

    window.setBackgroundColor(getInitialWindowBackgroundColor(shouldUseDarkColors));
    const { titleBarOverlay } = getWindowTitleBarOptions(shouldUseDarkColors, platform);
    if (hasTitleBarOverlay && typeof titleBarOverlay === "object") {
      window.setTitleBarOverlay(titleBarOverlay);
    }
  });
}

type RevealSubscription = (listener: () => void) => void;

function bindFirstRevealTrigger(
  subscribers: readonly RevealSubscription[],
  reveal: () => void,
): void {
  let revealed = false;
  const fire = () => {
    if (revealed) return;
    revealed = true;
    reveal();
  };
  for (const subscribe of subscribers) {
    subscribe(fire);
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const env = yield* HostProcess.Environment;
  const isWsl = environment.platform === "linux" && (env.WSL_DISTRO_NAME || env.WSL_INTEROP);
  const desktopState = yield* DesktopState.DesktopState;
  const assets = yield* DesktopAssets.DesktopAssets;
  const electronMenu = yield* ElectronMenu.ElectronMenu;
  const electronShell = yield* ElectronShell.ElectronShell;
  const electronTheme = yield* ElectronTheme.ElectronTheme;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const previewManager = yield* PreviewManager.PreviewManager;
  const previewPasskeys = yield* PreviewPasskeys.PreviewPasskeys;
  const primaryPaste = yield* DesktopPrimaryPaste.DesktopPrimaryPaste;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const electronApp = yield* ElectronApp.ElectronApp;
  const rendererHistory = yield* DesktopRendererHistory.DesktopRendererHistory;
  const telemetry = yield* Effect.serviceOption(DesktopTelemetryPublisher);
  const restartTiming = yield* Effect.serviceOption(DesktopRestartTiming.DesktopRestartTiming);
  // SCIENT-FORK:START — startup timing and background running, reported through the analytics path.
  const startupTiming = yield* Effect.serviceOption(DesktopStartupTiming.DesktopStartupTiming);
  const backgroundFacts = yield* Effect.serviceOption(
    DesktopBackgroundFacts.DesktopBackgroundFacts,
  );
  const facts = yield* Effect.serviceOption(DesktopUpdateFacts.DesktopUpdateFacts);
  let buttonsReported = false;
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the startup splash names WSL only while the primary backend uses it.
  const wslEnvironment = yield* Effect.serviceOption(DesktopWslEnvironment.DesktopWslEnvironment);
  // SCIENT-FORK:END
  const backendReadyRef = yield* Ref.make(false);
  // SCIENT-FORK: only the first automatic window may open quietly. A Dock click
  // or other explicit reveal during startup takes precedence, even before paint.
  let quietLaunch = environment.quietDevLaunch;
  let quietRelaunchMode: QuietRelaunchWindowMode | null = null;
  const updateCoordinator = yield* Effect.serviceOption(
    DesktopUpdateCoordinator.DesktopUpdateCoordinator,
  );
  let backendHasStarted = false;
  let mainClosedDuringStartup = false;
  // SCIENT-FORK: the person asked for a window while running in the background; cleared once shown.
  let windowRequestedInBackground = false;
  const splashWindowRef = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
  const context = yield* Effect.context<DesktopWindowRuntimeServices>();
  const runFork = Effect.runForkWith(context);
  const runPromise = Effect.runPromiseWith(context);
  // SCIENT-FORK:START — each app window flushes its own bounds; quitting flushes the main one.
  const flushWindowBounds = new Map<Electron.BrowserWindow, Effect.Effect<void>>();
  // SCIENT-FORK:END
  // SCIENT-FORK:START — New Window waits for a main window being created and opens beside it.
  const windowCreation = yield* Semaphore.make(1);
  // SCIENT-FORK:END
  const runSync = Effect.runSyncWith(context);
  const mainWindowMutex = yield* Semaphore.make(1);
  const pendingMainReveals = new WeakMap<Electron.BrowserWindow, Effect.Effect<void>>();
  // SCIENT-FORK: windows whose page failed to load for good, with the call that loads it again.
  const failedLoads = new WeakMap<Electron.BrowserWindow, () => void>();
  const revealMain = Effect.fn("desktop.window.revealMain")((window: Electron.BrowserWindow) =>
    Effect.suspend(() => {
      quietLaunch = false;
      return pendingMainReveals.get(window) ?? electronWindow.reveal(window);
    }),
  );
  // SCIENT-FORK:START — Electron keeps one listener per session, so it covers every open app window.
  const remoteRequestHeaderWindows = new Set<number>();
  let detachRemoteRequestHeaders: (() => void) | null = null;
  // SCIENT-FORK:END
  // A thread pop-out is an empty window the main renderer draws into, so it shares that page's
  // process and state. One IPC call from the app's top frame buys one window with that name.
  const allowedThreadPopoutNames = new Set<string>();
  const threadPopouts = new Map<string, Electron.BrowserWindow>();
  // SCIENT-FORK:START — several app windows each number their own pop-outs from one, so a name
  // means a window only together with the app window whose page opened it.
  const threadPopoutKey = (ownerWebContentsId: number, name: string) =>
    `${ownerWebContentsId}:${name}`;
  // SCIENT-FORK:END
  // The same rule as `workingKey` in the page's threadPopoutStore, which picks a capture's thread.
  let workingPopout: Electron.BrowserWindow | null = null;
  const workingThreadPopout = Effect.sync(() =>
    Option.filter(Option.fromNullishOr(workingPopout), (popout) => !popout.isDestroyed()),
  );
  // The theme as of the last sync, for the title bar of a pop-out opened after it.
  let shouldUseDarkColors = false;

  const dismissConnectingSplash = Effect.gen(function* () {
    const splash = yield* Ref.getAndSet(splashWindowRef, Option.none());
    if (Option.isSome(splash) && !splash.value.isDestroyed()) {
      splash.value.close();
    }
  });

  // Electron's first-window fallback can select the unregistered connecting splash; exclude it so main creation retries.
  const withoutSplash = (window: Option.Option<Electron.BrowserWindow>) =>
    Ref.get(splashWindowRef).pipe(
      Effect.map((splash) =>
        Option.isSome(splash) && Option.isSome(window) && window.value === splash.value
          ? Option.none<Electron.BrowserWindow>()
          : window,
      ),
    );

  const currentMainWindow = electronWindow.currentMainOrFirst.pipe(Effect.flatMap(withoutSplash));

  const zoomWindow = Effect.fn("desktop.window.zoomWindow")(function* (
    window: Electron.BrowserWindow,
    direction: MainWindowZoomDirection,
  ) {
    const webContents = window.webContents;
    webContents.setZoomLevel(
      direction === "reset" ? 0 : webContents.getZoomLevel() + (direction === "in" ? 0.5 : -0.5),
    );
    if (environment.platform === "darwin") syncMacosWindowButtons(window);
    // SCIENT-FORK:START — Chromium zoom is per origin, so every app window changed with this one.
    if (environment.platform === "darwin") {
      for (const appWindow of yield* electronWindow.appWindows) syncMacosWindowButtons(appWindow);
    }
    // SCIENT-FORK:END
    for (const popout of threadPopouts.values()) {
      popout.webContents.setZoomLevel(webContents.getZoomLevel());
      if (environment.platform === "darwin") syncMacosWindowButtons(popout);
    }
    // App zoom propagates to guests; restore each preview's own zoom.
    yield* previewManager.reapplyZoom();
  });

  // SCIENT-FORK:START — several app windows share one desktop process.
  const createWindow = Effect.fn("desktop.window.createWindow")(function* (
    options: AppWindowOptions = {},
  ): Effect.fn.Return<Option.Option<Electron.BrowserWindow>, DesktopWindowError> {
    const additionalWindow = options.cascadeFrom !== undefined;
    // SCIENT-FORK:END
    if (yield* Ref.get(desktopState.quitting)) return Option.none();
    yield* previewManager.getBrowserSession();
    const applicationUrl = getDesktopUrl(environment.isDevelopment);
    const iconPaths = yield* assets.iconPaths;
    const iconOption = getIconOption(iconPaths, environment.platform);
    shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
    let persistedSettings = yield* desktopSettings.get;
    const displayBoundsResult = yield* Effect.sync(() => {
      try {
        return {
          _tag: "Success" as const,
          displays: Electron.screen.getAllDisplays(),
          primaryDisplay: Electron.screen.getPrimaryDisplay(),
        };
      } catch (cause) {
        return { _tag: "Failure" as const, cause };
      }
    });
    const displayBounds =
      displayBoundsResult._tag === "Success"
        ? displayBoundsResult.displays.map((display) => display.bounds)
        : yield* logWindowWarning("failed to read connected displays; using defaults", {
            cause: displayBoundsResult.cause,
          }).pipe(Effect.as<readonly Electron.Rectangle[]>([]));
    // SCIENT-FORK:START — one-time main window size updates for older profiles.
    if (displayBoundsResult._tag === "Success") {
      persistedSettings = yield* applyOneTimeMainWindowSizing(
        desktopSettings,
        persistedSettings,
        displayBoundsResult.displays,
        displayBoundsResult.primaryDisplay,
      );
    }
    // SCIENT-FORK:END
    // SCIENT-FORK:START — an additional window neither restores nor maximizes to the saved state.
    if (additionalWindow) {
      persistedSettings = {
        ...persistedSettings,
        mainWindowBounds: null,
        mainWindowMaximized: false,
      };
    }
    // SCIENT-FORK:END
    const persistedBounds = persistedSettings.mainWindowBounds;
    // SCIENT-FORK:START — an additional window opens beside its source or under the pointer.
    const initialBounds =
      additionalWindowBounds(
        options,
        displayBoundsResult._tag === "Success"
          ? displayBoundsResult.displays.map((display) => display.workArea)
          : [],
      ) ??
      resolveInitialMainWindowBounds(
        persistedBounds,
        displayBounds,
        displayBoundsResult._tag === "Success"
          ? displayBoundsResult.primaryDisplay.workArea
          : undefined,
      );
    // SCIENT-FORK:END
    const restoredPersistedBounds = persistedBounds !== null && initialBounds === persistedBounds;
    if (persistedBounds !== null && !restoredPersistedBounds) {
      yield* logWindowWarning("saved main window bounds could not be restored; using defaults");
    }
    if (yield* Ref.get(desktopState.quitting)) return Option.none();
    const window = yield* electronWindow.create({
      ...initialBounds,
      minWidth: DesktopAppSettings.MIN_MAIN_WINDOW_SIZE.width,
      minHeight: DesktopAppSettings.MIN_MAIN_WINDOW_SIZE.height,
      show: false,
      autoHideMenuBar: true,
      ...(environment.platform === "darwin" ? { disableAutoHideCursor: true } : {}),
      backgroundColor: getInitialWindowBackgroundColor(shouldUseDarkColors),
      ...iconOption,
      title: environment.displayName,
      ...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform),
      webPreferences: {
        preload: environment.preloadPath,
        scrollBounce: true,
        // Hidden-renderer throttling stalls first paint; re-enable it after the first reveal.
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: true,
        // SCIENT-FORK: Secondary windows keep their layout through reloads in session storage.
        ...(additionalWindow ? { additionalArguments: ["--scient-additional-window"] } : {}),
        // Guest fullscreen propagates to the embedder; both must opt out to keep it inside the webview.
        // The app's own fullscreen elements reach OS fullscreen through syncHtmlFullscreen.
        disableHtmlFullscreenWindowResize: true,
      },
    });
    // SCIENT-FORK: marked before any awaited setup, so the older second-instance reveal, which
    // can find this window by its native fallback, never shows it blank.
    const createdInBackground = yield* Ref.get(desktopState.background);
    if (createdInBackground) markAwaitingFirstReveal(window);
    if (yield* Ref.get(desktopState.quitting)) {
      yield* electronWindow.destroyAll;
      return Option.none();
    }

    if (isWsl) WslImagePaste.trackWslImagePaste(window.webContents);
    pendingMainReveals.set(window, Effect.void);
    yield* rendererHistory.register(window.webContents, { surface: "main" });
    if (environment.platform === "darwin") {
      window.setAutoHideCursor(false);
    }
    // SCIENT-FORK:START — maximize can itself show and focus a hidden window.
    const quietWindow = quietLaunch && !additionalWindow;
    let deferMaximize = quietWindow && persistedSettings.mainWindowMaximized;
    if (quietWindow) {
      // Keep automation and screenshots running when another window covers the candidate.
      holdBackgroundThrottlingOff(window.webContents, "quiet-launch", true);
      window.once("focus", () => {
        holdBackgroundThrottlingOff(window.webContents, "quiet-launch", false);
        if (deferMaximize) {
          deferMaximize = false;
          window.maximize();
        }
      });
    }
    // SCIENT-FORK:END
    let boundsPersistFiber: Fiber.Fiber<void, never> | undefined;
    let pendingBoundsPersistFiber: Fiber.Fiber<void, never> | undefined;
    // SCIENT-FORK:START — an additional window saves bounds only once the user moves it.
    let boundsPersistenceEnabled =
      !additionalWindow && (persistedBounds === null || restoredPersistedBounds);
    // SCIENT-FORK:END
    const readPersistableState = makeWindowStateReader(
      window,
      restoredPersistedBounds
        ? { bounds: persistedBounds, isMaximized: persistedSettings.mainWindowMaximized }
        : null,
    );
    const fallbackWindowBounds = boundsPersistenceEnabled
      ? null
      : (readPersistableState()?.bounds ?? null);
    const fallbackWindowMaximized = persistedSettings.mainWindowMaximized;
    const persistCurrentBounds = (): Fiber.Fiber<void, never> | undefined => {
      if (!boundsPersistenceEnabled || deferMaximize) {
        return pendingBoundsPersistFiber;
      }
      const state = readPersistableState();
      if (state === null) {
        return pendingBoundsPersistFiber;
      }
      pendingBoundsPersistFiber = runFork(
        desktopSettings.setMainWindowBounds(state.bounds, state.isMaximized).pipe(
          Effect.asVoid,
          Effect.catch((error) =>
            logWindowWarning("failed to persist main window bounds", {
              message: error.message,
            }),
          ),
        ),
      );
      return pendingBoundsPersistFiber;
    };
    let lastDisplayId: number | undefined;
    const scheduleBoundsPersist = () => {
      const state = readPersistableState();
      lastDisplayId = state?.displayId;
      if (
        !boundsPersistenceEnabled &&
        (state === null ||
          (fallbackWindowBounds !== null &&
            windowBoundsEqual(state.bounds, fallbackWindowBounds) &&
            state.isMaximized === fallbackWindowMaximized))
      ) {
        return;
      }
      boundsPersistenceEnabled = true;
      if (boundsPersistFiber !== undefined) {
        const fiber = boundsPersistFiber;
        boundsPersistFiber = undefined;
        runFork(Fiber.interrupt(fiber));
      }
      boundsPersistFiber = runFork(
        Effect.sleep(MAIN_WINDOW_BOUNDS_PERSIST_DEBOUNCE_MS).pipe(
          Effect.andThen(
            Effect.sync(() => {
              boundsPersistFiber = undefined;
              void persistCurrentBounds();
            }),
          ),
        ),
      );
    };
    const clearBoundsPersist = () => {
      if (boundsPersistFiber === undefined) {
        return;
      }
      const fiber = boundsPersistFiber;
      boundsPersistFiber = undefined;
      runFork(Fiber.interrupt(fiber));
    };
    const flushBoundsPersist = Effect.sync(() => {
      clearBoundsPersist();
      return persistCurrentBounds();
    }).pipe(
      Effect.flatMap((fiber) =>
        fiber === undefined ? Effect.void : Fiber.join(fiber).pipe(Effect.asVoid),
      ),
    );
    // SCIENT-FORK:START — each app window flushes its own bounds; quitting flushes the main one.
    flushWindowBounds.set(window, flushBoundsPersist);
    // SCIENT-FORK:END

    yield* previewManager.setMainWindow(window);
    if (yield* Ref.get(desktopState.quitting)) {
      yield* electronWindow.destroyAll;
      return Option.none();
    }
    window.webContents.on("dom-ready", () => {
      void trackHostComposition(window.webContents).catch(() => {});
    });
    window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
      if (
        typeof params.partition !== "string" ||
        !previewManager.isBrowserPartition(params.partition)
      ) {
        event.preventDefault();
        return;
      }
      // The guest always runs the app's own preload, whatever the element asked for.
      webPreferences.preload = environment.previewPickPreloadPath;
      webPreferences.sandbox = true;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.disableHtmlFullscreenWindowResize = true;
      // SCIENT-FORK:START — Scient Browser: Chromium's eye in a tab's password boxes.
      webPreferences.enableBlinkFeatures = BROWSER_TAB_BLINK_FEATURES;
      // SCIENT-FORK:END
      // Default mode keys zoom by host across the partition and resets it to app zoom on every
      // cross-document commit; isolated keeps each tab's zoom on its own frame across navigations.
      webPreferences.zoomMode = "isolated";
      if (previewPasskeys.bridgeEnabled) {
        webPreferences.additionalArguments = [
          ...(webPreferences.additionalArguments ?? []),
          PASSKEY_BRIDGE_ARGUMENT,
        ];
      }
      if (!primaryPaste.enabled) {
        webPreferences.additionalArguments = [
          ...(webPreferences.additionalArguments ?? []),
          PRIMARY_PASTE_DISABLED_ARGUMENT,
        ];
      }
    });

    const contextMenuContents = new WeakSet<Electron.WebContents>();
    const installContextMenu = (
      originalWindow: Electron.BrowserWindow,
      contents: Electron.WebContents,
      isBrowserContents = false,
    ): void => {
      if (contextMenuContents.has(contents)) return;
      contextMenuContents.add(contents);
      contents.on("context-menu", (event, params) => {
        event.preventDefault();
        if (contents.isDestroyed()) return;
        const host = isBrowserContents ? previewOwner(contents) : null;
        const ownerWindow = host ? Electron.BrowserWindow.fromWebContents(host) : originalWindow;
        if (!ownerWindow || ownerWindow.isDestroyed()) return;
        // Right-clicking a guest may leave native editing roles targeting the host renderer.
        contents.focus();

        const menuTemplate: Electron.MenuItemConstructorOptions[] = [];

        if (isBrowserContents) {
          menuTemplate.push(
            {
              label: m(msg("Reload")),
              click: () => {
                if (!contents.isDestroyed()) contents.reload();
              },
            },
            { type: "separator" },
          );
        }

        // SCIENT-FORK:START — Scient's spelling suggestions and the Spelling Languages submenu.
        menuTemplate.push(...spellingMenuItems(contents, params));
        // SCIENT-FORK:END

        if (Option.isSome(ElectronShell.parseSafeExternalUrl(params.linkURL))) {
          menuTemplate.push(
            {
              label: m(msg("Copy Link")),
              click: () => {
                void runPromise(electronShell.copyText(params.linkURL));
              },
            },
            { type: "separator" },
          );
        }

        const mailtoAddress = parseMailtoAddress(params.linkURL);
        if (Option.isSome(mailtoAddress)) {
          menuTemplate.push(
            {
              label: m(msg("Copy Email Address")),
              click: () => {
                void runPromise(electronShell.copyText(mailtoAddress.value));
              },
            },
            { type: "separator" },
          );
        }

        if (params.mediaType === "image") {
          menuTemplate.push({
            label: m(msg("Copy Image")),
            click: () => {
              void runPromise(
                Effect.tryPromise({
                  try: () =>
                    copyContextMenuImage(contents, params, (png) =>
                      runPromise(writeClipboardPng(png)),
                    ),
                  catch: (cause) => new ContextMenuImageCopyError({ cause }),
                }).pipe(Effect.catch(() => logWindowWarning("failed to copy context-menu image"))),
              );
            },
          });
          menuTemplate.push({ type: "separator" });
        }

        menuTemplate.push(
          {
            role: "cut",
            label: m(msg({ context: "Edit menu item" })`Cut`),
            enabled: params.editFlags.canCut,
          },
          {
            role: "copy",
            label: m(msg({ context: "Edit menu item" })`Copy`),
            enabled: params.editFlags.canCopy,
          },
          {
            role: "paste",
            label: m(msg({ context: "Edit menu item" })`Paste`),
            enabled: params.editFlags.canPaste,
          },
          {
            role: "selectAll",
            label: m(msg({ context: "Edit menu item" })`Select All`),
            enabled: params.editFlags.canSelectAll,
          },
        );

        void runPromise(
          electronMenu.popupTemplate({
            window: ownerWindow,
            template: menuTemplate,
            ...(params.frame ? { frame: params.frame } : {}),
            source: Option.some(params.menuSourceType),
          }),
        );
      });
      contents.on("did-create-window", (popup) => {
        installContextMenu(popup, popup.webContents, isBrowserContents);
      });
    };
    installContextMenu(window, window.webContents);
    window.webContents.on("did-attach-webview", (_event, contents) => {
      installContextMenu(window, contents, true);
      void runPromise(previewManager.prepareWebview(contents));
    });

    // Popups from every frame in this window arrive here without a caller, so only web links
    // pass. The app opens editors and other applications over IPC.
    const openWebLink = ({ url }: { readonly url: string }) => {
      if (Option.isSome(ElectronShell.parseWebExternalUrl(url))) {
        void runPromise(electronShell.openExternal(url));
      }
      return { action: "deny" } as const;
    };
    window.webContents.setWindowOpenHandler((details) => {
      if (
        details.url !== "about:blank" ||
        // SCIENT-FORK: a ticket admits only a pop-out of the app window whose page asked for it.
        !allowedThreadPopoutNames.delete(threadPopoutKey(window.webContents.id, details.frameName))
      ) {
        return openWebLink(details);
      }
      const { workAreaSize } = Electron.screen.getDisplayMatching(window.getBounds());
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: Math.min(THREAD_POPOUT_SIZE.width, workAreaSize.width),
          height: Math.min(THREAD_POPOUT_SIZE.height, workAreaSize.height),
          minWidth: DesktopAppSettings.MIN_MAIN_WINDOW_SIZE.width,
          minHeight: DesktopAppSettings.MIN_MAIN_WINDOW_SIZE.height,
          autoHideMenuBar: true,
          backgroundColor: window.getBackgroundColor(),
          ...iconOption,
          // The chat draws its own header, like the main window.
          ...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform),
        },
      };
    });
    // Chromium asks this before handing a navigation to an OS protocol handler, and grants it
    // when nothing answers. External links are opened through ElectronShell only.
    window.webContents.session.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(permission !== "openExternal"),
    );
    // SCIENT-FORK:START — configureSpelling (scient/spelling/ipc.ts) already applies the system
    // languages and keeps the ones the user turned off; T3's per-window seeding would re-add them.
    // SCIENT-FORK:END
    window.webContents.on("will-navigate", (event, url) => {
      if (
        isSameOriginRendererNavigation({
          applicationUrl,
          navigationUrl: url,
        })
      ) {
        return;
      }

      event.preventDefault();
      if (Option.isSome(ElectronShell.parseSafeExternalUrl(url))) {
        void runPromise(electronShell.openExternal(url));
      }
    });

    const quitShortcutHandler = makeQuitShortcutHandler({
      platform: environment.platform,
      getMode: () =>
        runPromise(
          Effect.map(
            clientSettings.get,
            Option.match({
              onNone: () => DEFAULT_CLIENT_SETTINGS.confirmQuit,
              onSome: (settings) => settings.confirmQuit,
            }),
          ),
        ),
      watchKeyHold: environment.platform === "darwin" ? watchMacKeyHold : undefined,
      notify: (hint) => {
        if (!window.isDestroyed()) {
          window.webContents.send(QUIT_SHORTCUT_CHANNEL, hint);
        }
      },
      // Hold focus until shortcut release so remaining repeats cannot reach the next app.
      concealWindow: () => {
        concealPendingQuitWindow(window);
        for (const popout of threadPopouts.values()) {
          concealPendingQuitWindow(popout);
        }
      },
      quit: () => {
        void runPromise(electronApp.quit);
      },
    });
    // SCIENT-FORK:START
    quitShortcutHandlers.set(window.webContents, quitShortcutHandler);
    // SCIENT-FORK:END
    // SCIENT-FORK:START — this app window's own pop-outs. Another app window's page draws its own,
    // so they outlive this page's reload, crash or close.
    const ownThreadPopouts = new Set<Electron.BrowserWindow>();
    // SCIENT-FORK:END
    window.webContents.on("did-create-window", (popout, { frameName }) => {
      if (threadPopouts.size > 0 && !popout.isFullScreen()) {
        const bounds = popout.getBounds();
        const cascaded = cascadedPopoutBounds(
          bounds,
          Array.from(threadPopouts.values(), (open) => open.getBounds()),
          Electron.screen.getDisplayMatching(bounds).workArea,
        );
        if (!windowBoundsEqual(cascaded, bounds)) popout.setBounds(cascaded);
      }
      // SCIENT-FORK:START — pop-outs belong to the app window whose page opened them.
      const popoutKey = threadPopoutKey(window.webContents.id, frameName);
      threadPopouts.set(popoutKey, popout);
      ownThreadPopouts.add(popout);
      // SCIENT-FORK:END
      // SCIENT-FORK:START — the opener's renderer owns SnapShot events for this pop-out.
      const focusPopout = () => {
        workingPopout = popout;
        void runPromise(electronWindow.setMain(window));
      };
      if (popout.isFocused()) focusPopout();
      popout.on("focus", focusPopout);
      // SCIENT-FORK:END
      // The app runs in this window's page. A covered or minimized page stops its frames,
      // timers and resize observers, which would freeze every pop-out it draws.
      holdBackgroundThrottlingOff(window.webContents, "thread-popouts", true);
      popout.webContents.setZoomLevel(window.webContents.getZoomLevel());
      popout.webContents.on("zoom-changed", (_event, direction) => {
        if (window.isDestroyed()) return;
        runFork(zoomWindow(window, direction));
      });
      if (environment.platform === "darwin") {
        syncMacosWindowButtons(popout);
        // The page that draws the pop-out runs in this window, so it hears the pop-out's state here.
        // A pop-out opened from a full screen window starts full screen without an enter event.
        // The page subscribes in the same task as `window.open`, so this message cannot beat it.
        if (popout.isFullScreen()) {
          window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, true, frameName);
        }
        popout.on("enter-full-screen", () => {
          if (!window.isDestroyed()) {
            window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, true, frameName);
          }
        });
        fitUnmaximizedWindowAfterDisplayRemoval(
          popout,
          () => Electron.screen.getDisplayMatching(popout.getBounds()).id,
        );
        popout.on("leave-full-screen", () => {
          syncMacosWindowButtons(popout);
          if (!window.isDestroyed()) {
            window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, false, frameName);
          }
        });
      }
      if (environment.platform === "win32") {
        const readPopoutState = makeWindowStateReader(popout, null);
        readPopoutState();
        popout.on("resize", readPopoutState);
        popout.on("move", readPopoutState);
        popout.on("maximize", readPopoutState);
        popout.on("unmaximize", readPopoutState);
        returnToDisplayAfterRestore(popout, readPopoutState);
      }
      popout.webContents.setWindowOpenHandler(openWebLink);
      installWindowInputHandlers(popout);
      if (isWsl) WslImagePaste.trackWslImagePaste(popout.webContents);
      // The document must stay the empty one the app draws into.
      popout.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (Option.isSome(ElectronShell.parseSafeExternalUrl(url))) {
          void runPromise(electronShell.openExternal(url));
        }
      });
      popout.once("closed", () => {
        // SCIENT-FORK:START — pop-outs belong to the app window whose page opened them.
        threadPopouts.delete(popoutKey);
        ownThreadPopouts.delete(popout);
        // SCIENT-FORK:END
        if (workingPopout === popout) workingPopout = null;
        // SCIENT-FORK: this page's hold ends with its own last pop-out.
        if (ownThreadPopouts.size === 0 && !window.isDestroyed()) {
          holdBackgroundThrottlingOff(window.webContents, "thread-popouts", false);
        }
      });
    });
    // A pop-out is empty once the page that draws it reloads, crashes or closes.
    const closeThreadPopouts = () => {
      // SCIENT-FORK: only this page draws these pop-outs.
      for (const popout of ownThreadPopouts) popout.destroy();
    };
    // A committed load replaces the page. A link that `will-navigate` cancels does not.
    // SCIENT-FORK:START — Electron finishes and paints error pages too. Only a committed
    // main-frame navigation proves that a failed first load has been replaced.
    let firstLoadFailed = false;
    window.webContents.on("did-navigate", () => {
      closeThreadPopouts();
      firstLoadFailed = false;
      failedLoads.delete(window);
    });
    // SCIENT-FORK:END
    function installWindowInputHandlers(targetWindow: Electron.BrowserWindow) {
      const altMenuTap =
        environment.platform === "darwin"
          ? undefined
          : makeAltMenuTap(() => {
              if (window.isDestroyed() || targetWindow.isDestroyed()) return;
              Electron.Menu.getApplicationMenu()?.popup({
                window: targetWindow,
                x: 0,
                y:
                  environment.platform === "win32"
                    ? WINDOWS_TITLEBAR_HEIGHT
                    : WORKSPACE_TOPBAR_HEIGHT,
              });
            });
      if (altMenuTap) {
        targetWindow.on("blur", altMenuTap.reset);
      }
      targetWindow.webContents.on("before-input-event", (event, input) => {
        quitShortcutHandler(event, input);
        if (targetWindow.isDestroyed()) return;
        altMenuTap?.onKey(input);
        // The advertised exit key takes priority over a custom binding while fullscreen.
        if (
          environment.platform !== "darwin" &&
          input.type === "keyDown" &&
          input.key === "F11" &&
          !input.control &&
          !input.meta &&
          !input.shift &&
          !input.alt &&
          (input.isAutoRepeat || targetWindow.isFullScreen())
        ) {
          event.preventDefault();
          if (!input.isAutoRepeat) targetWindow.setFullScreen(false);
        }
        // Cmd/Ctrl+W reaches the renderer; DevTools uses the native menu shortcut.
        const isCloseShortcut =
          (environment.platform === "darwin" ? input.meta : input.control) &&
          !input.alt &&
          !input.shift &&
          input.key.toLowerCase() === "w";
        targetWindow.webContents.setIgnoreMenuShortcuts(isCloseShortcut);
        // A held Cmd/Ctrl+W closes one tab or terminal, not each one behind it.
        if (input.type === "keyDown" && input.isAutoRepeat && isCloseShortcut) {
          event.preventDefault();
        }
      });
      if (environment.platform === "darwin") {
        const isStrayMove = makeStrayMacMouseMoveCheck(() =>
          Electron.screen.getCursorScreenPoint(),
        );
        targetWindow.webContents.on("before-mouse-event", (event, input) => {
          if (isStrayMove(input)) event.preventDefault();
        });
      }
      targetWindow.webContents.on("input-event", (_event, input) => {
        if (targetWindow.isDestroyed()) return;
        if (input.type === "mouseDown" || input.type === "mouseWheel") altMenuTap?.disarm();
        if (window.isDestroyed()) return;
        if (input.type === "gestureScrollBegin") {
          window.webContents.send(TRACKPAD_SCROLL_BEGIN_CHANNEL);
        } else if (input.type === "gestureScrollEnd") {
          window.webContents.send(TRACKPAD_SCROLL_END_CHANNEL);
        }
      });
      return altMenuTap;
    }
    const altMenuTap = installWindowInputHandlers(window);
    // SCIENT-FORK:START — guest webviews follow the app window that currently owns them.
    if (altMenuTap) altMenus.set(window.webContents, altMenuTap);
    // SCIENT-FORK:END
    // A focused Browser page receives the keys instead of the app page.
    window.webContents.on("did-attach-webview", (_event, contents) => {
      contents.on("before-input-event", (inputEvent, input) => {
        // Agent input reaches unfocused pages too; only a page holding keyboard focus counts.
        // SCIENT-FORK:START — a Browser page can move to another window, which then owns its keys;
        // the window it first attached to may be gone.
        if (!contents.isFocused() || contents.focusedFrame === null) {
          return;
        }
        const owner = previewOwner(contents) ?? (window.isDestroyed() ? null : window.webContents);
        if (owner) quitShortcutHandlers.get(owner)?.(inputEvent, input);
        altMenus.get(previewOwner(contents) ?? contents)?.onKey(input);
        // SCIENT-FORK:END
      });
      if (altMenuTap) {
        contents.on("input-event", (_inputEvent, input) => {
          if (input.type === "mouseDown" || input.type === "mouseWheel")
            altMenus.get(previewOwner(contents) ?? contents)?.disarm();
        });
      }
    });
    // Ctrl+wheel bypasses menus; guest contents emit their own zoom-changed event.
    window.webContents.on("zoom-changed", (_event, direction) => {
      if (window.isDestroyed()) return;
      runFork(zoomWindow(window, direction));
    });

    // The renderer titles the window after the open thread; only a blank title
    // falls back to the app name.
    window.on("page-title-updated", (event, title) => {
      if (title.trim() !== "") return;
      event.preventDefault();
      window.setTitle(environment.displayName);
    });
    window.on("resize", scheduleBoundsPersist);
    window.on("move", scheduleBoundsPersist);
    window.on("maximize", scheduleBoundsPersist);
    window.on("unmaximize", scheduleBoundsPersist);
    const shouldHideOnClose = Effect.gen(function* () {
      if (yield* Ref.get(desktopState.quitting)) return false;
      // SCIENT-FORK: only the last app window goes to the tray. The others close normally.
      if ((yield* electronWindow.appWindows).length > 1) return false;
      return yield* Ref.get(desktopState.closeToTray);
    });
    // SCIENT-FORK:START — Clerk can show a loaded window directly, even if Electron skipped
    // ready-to-show. Only a failed load needs the tray activation path for a retry.
    const hideToTray = () => {
      if (failedLoads.has(window)) markAwaitingFirstReveal(window);
      window.hide();
      runSync(Ref.set(desktopState.background, true));
      if (Option.isSome(backgroundFacts)) runFork(backgroundFacts.value.windowlessStarted);
    };
    // SCIENT-FORK:END
    let sessionEnding = false;
    // A session-end query can be canceled; bypass the tray only once logoff is final.
    window.on("session-end", () => {
      sessionEnding = true;
    });
    let trayHostCheck: "none" | "pending" | "missing" = "none";
    window.on("close", (event) => {
      runFork(flushBoundsPersist);
      if (sessionEnding || trayHostCheck === "missing" || !runSync(shouldHideOnClose)) return;
      event.preventDefault();
      if (environment.platform !== "linux") {
        hideToTray();
        return;
      }
      if (trayHostCheck === "pending") return;
      trayHostCheck = "pending";
      runFork(
        Effect.gen(function* () {
          const canHide = yield* linuxTrayHostAvailable;
          if (canHide) yield* yield* Ref.get(desktopState.restoreTrayIcon);
          if (window.isDestroyed()) return;
          if (canHide && (yield* shouldHideOnClose)) {
            trayHostCheck = "none";
            hideToTray();
            return;
          }
          // SCIENT-FORK: the window-all-closed listener must also see that no tray is available.
          if (!canHide) yield* Ref.set(desktopState.closeToTray, false);
          // Hidden without an icon, the app would run with no way to see or stop it.
          trayHostCheck = "missing";
          window.close();
        }),
      );
    });
    // SCIENT-FORK:START — the most recently focused app window is main.
    window.on("focus", () => {
      workingPopout = null;
      void runPromise(electronWindow.setMain(window));
    });
    // SCIENT-FORK:END
    // While a pop-out holds throttling off, this page reads as visible even when minimized or hidden.
    const sendHiddenState = () => {
      if (window.isDestroyed()) return;
      window.webContents.send(
        WINDOW_HIDDEN_STATE_CHANNEL,
        window.isMinimized() || !window.isVisible(),
      );
    };
    window.on("minimize", sendHiddenState);
    window.on("restore", sendHiddenState);
    if (environment.platform === "win32") {
      returnToDisplayAfterRestore(window, readPersistableState);
    }
    window.on("hide", sendHiddenState);
    window.on("show", () => {
      // SCIENT-FORK: Clerk handles launches once visible, even during a retry.
      clearAwaitingFirstReveal(window);
      sendHiddenState();
      if (!runSync(Ref.getAndSet(desktopState.background, false))) return;
      windowRequestedInBackground = false;
      if (Option.isSome(backgroundFacts)) runFork(backgroundFacts.value.windowShown);
    });

    if (environment.platform === "darwin") {
      // scheduleBoundsPersist has just read the display for the same maximize event.
      fitUnmaximizedWindowAfterDisplayRemoval(window, () => lastDisplayId);
      // Mouse drivers can deliver Back/Forward as macOS swipe gestures instead of buttons.
      window.on("swipe", (_event, direction) => {
        // The page moves itself: webContents history also counts pages visited inside HTML files.
        if (direction === "left") window.webContents.send(MENU_ACTION_CHANNEL, "navigation.back");
        else if (direction === "right")
          window.webContents.send(MENU_ACTION_CHANNEL, "navigation.forward");
      });
    }
    window.on("enter-full-screen", () => {
      window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, true);
    });
    window.on("leave-full-screen", () => {
      if (environment.platform === "darwin") syncMacosWindowButtons(window);
      window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, false);
    });

    let developmentLoadRetryIndex = 0;
    let developmentLoadRetryFiber: Fiber.Fiber<void, never> | undefined;
    let rendererRecoveryTimestamps: number[] = [];
    const clearDevelopmentLoadRetry = () => {
      if (developmentLoadRetryFiber === undefined) {
        return;
      }
      const retryFiber = developmentLoadRetryFiber;
      developmentLoadRetryFiber = undefined;
      runFork(Fiber.interrupt(retryFiber));
    };
    // SCIENT-FORK:START — an additional window can open at an app route.
    const windowUrl = appWindowUrl(applicationUrl, options.route ?? Option.none());
    // SCIENT-FORK:END
    const loadApplication = () => {
      if (window.isDestroyed()) {
        return;
      }
      // SCIENT-FORK:START — an additional window can open at an app route.
      void window.loadURL(windowUrl).catch(() => undefined);
      // SCIENT-FORK:END
    };
    const scheduleDevelopmentLoadRetry = () => {
      if (developmentLoadRetryFiber !== undefined || window.isDestroyed()) {
        return undefined;
      }

      const retryIndex = Math.min(
        developmentLoadRetryIndex,
        DEVELOPMENT_LOAD_RETRY_DELAYS_MS.length - 1,
      );
      const retryInMs = DEVELOPMENT_LOAD_RETRY_DELAYS_MS[retryIndex] ?? 2_000;
      developmentLoadRetryIndex += 1;
      developmentLoadRetryFiber = runFork(
        Effect.sleep(retryInMs).pipe(
          Effect.andThen(
            Effect.sync(() => {
              developmentLoadRetryFiber = undefined;
              if (!window.isDestroyed()) {
                loadApplication();
              }
            }),
          ),
        ),
      );
      return retryInMs;
    };

    window.webContents.on("did-finish-load", () => {
      // SCIENT-FORK: keep the retry through the error page's load events.
      if (firstLoadFailed) return;
      if (
        environment.isDevelopment &&
        !isSameOriginRendererNavigation({
          applicationUrl,
          navigationUrl: window.webContents.getURL(),
        })
      ) {
        return;
      }
      clearDevelopmentLoadRetry();
      // SCIENT-FORK: Clerk can show a recovered foreground window directly.
      if (!createdInBackground) clearAwaitingFirstReveal(window);
      developmentLoadRetryIndex = 0;
      if (environment.platform === "darwin") {
        syncMacosWindowButtons(window);
        // SCIENT-FORK:START — the page reports the room Electron reserved, once it has loaded.
        void detectMirroredMacosWindowButtons(window).then(
          (mirrored) => {
            if (!mirrored) return;
            syncMacosWindowButtons(window);
            if (buttonsReported || Option.isNone(facts)) return;
            buttonsReported = true;
            void runPromise(facts.value.record("app.window.buttons_corrected", {}));
          },
          // The page went away while answering; the next load measures again.
          () => undefined,
        );
        // SCIENT-FORK:END
      }
    });
    window.webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame) {
          return;
        }
        const retryInMs =
          environment.isDevelopment &&
          isRetryableDevelopmentRendererLoadFailure({
            applicationUrl,
            errorCode,
            isMainFrame,
            validatedUrl: validatedURL,
          })
            ? scheduleDevelopmentLoadRetry()
            : undefined;
        void runPromise(
          logWindowWarning("main window failed to load", {
            errorCode,
            errorDescription,
            url: validatedURL,
            ...(retryInMs === undefined ? {} : { retryInMs }),
          }),
        );
        // SCIENT-FORK:START — background running: a window asked for that will not show. The next
        // request loads it again instead of reusing a window whose page never loaded.
        if (retryInMs === undefined && (!firstRevealComplete || firstLoadFailed)) {
          firstLoadFailed = true;
          failedLoads.set(window, loadApplication);
          if (runSync(Ref.get(desktopState.background))) markAwaitingFirstReveal(window);
          if (Option.isSome(backgroundFacts)) void runPromise(backgroundFacts.value.windowNotShown);
        }
        // SCIENT-FORK:END
      },
    );
    window.webContents.on("render-process-gone", (_event, details) => {
      closeThreadPopouts();
      const recoverable =
        details.reason === "crashed" ||
        details.reason === "oom" ||
        details.reason === "killed" ||
        details.reason === "abnormal-exit";
      // SCIENT-FORK:START - renderer health remains subject to Scient telemetry policy.
      if (recoverable && Option.isSome(telemetry)) {
        runFork(
          telemetry.value
            .publishHealth({
              version: 1,
              type: "scientAppHealth",
              component: "renderer",
              failureClass: details.reason === "oom" ? "resource-exhaustion" : "process-crash",
              // `recoverable` admitted only these reasons.
              exitReason: details.reason as "crashed" | "oom" | "killed" | "abnormal-exit",
              exitCode: details.exitCode,
            })
            .pipe(Effect.ignoreCause()),
        );
      }
      // SCIENT-FORK:END

      runFork(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          rendererRecoveryTimestamps = rendererRecoveryTimestamps.filter(
            (timestamp) => now - timestamp < RENDERER_RECOVERY_WINDOW_MS,
          );
          const shouldRecover = recoverable && !window.isDestroyed();
          // Past the budget, wait for the oldest attempt to leave the window instead of
          // giving up, so a crash loop backs off but never leaves the window blank.
          const oldestAttempt =
            rendererRecoveryTimestamps.length >= RENDERER_RECOVERY_MAX_ATTEMPTS
              ? rendererRecoveryTimestamps[
                  rendererRecoveryTimestamps.length - RENDERER_RECOVERY_MAX_ATTEMPTS
                ]
              : undefined;
          const reloadInMs =
            oldestAttempt === undefined
              ? RENDERER_RECOVERY_RELOAD_DELAY_MS
              : Math.max(
                  RENDERER_RECOVERY_RELOAD_DELAY_MS,
                  oldestAttempt + RENDERER_RECOVERY_WINDOW_MS - now,
                );
          yield* logWindowWarning("main window render process gone", {
            reason: details.reason,
            exitCode: details.exitCode,
            recovering: shouldRecover,
            ...(shouldRecover ? { reloadInMs } : {}),
          });
          if (!shouldRecover) {
            return;
          }
          rendererRecoveryTimestamps.push(now + reloadInMs);
          yield* Effect.sleep(reloadInMs);
          if (!window.isDestroyed()) {
            loadApplication();
          }
        }),
      );
    });

    const revealSubscribers: RevealSubscription[] = [(fire) => window.once("ready-to-show", fire)];
    if (environment.platform === "linux") {
      revealSubscribers.push((fire) => window.webContents.once("did-finish-load", fire));
    }
    let rendererReady = false;
    let firstRevealComplete = false;
    const revealWhenReady = Effect.gen(function* () {
      if (
        !rendererReady ||
        firstRevealComplete ||
        window.isDestroyed() ||
        (yield* Ref.get(desktopState.quitting))
      )
        return;
      firstRevealComplete = true;
      pendingMainReveals.delete(window);
      // SCIENT-FORK: background running.
      clearAwaitingFirstReveal(window);
      // SCIENT-FORK:START — keep a taskbar entry without requesting foreground activation.
      if (!quietWindow) window.webContents.setBackgroundThrottling(true);
      let stayedHidden = false;
      if (quietLaunch && quietWindow) {
        quietLaunch = false;
        const mode = quietRelaunchMode;
        quietRelaunchMode = null;
        if (mode === "hidden" || mode === "windowless") {
          // Keep painted and hidden without stealing foreground focus or clearing background state.
          stayedHidden = true;
        } else if (mode === "minimized") {
          window.showInactive();
          window.minimize();
        } else {
          window.showInactive();
        }
      } else {
        deferMaximize = false;
        if (persistedSettings.mainWindowMaximized) window.maximize();
        yield* electronWindow.reveal(window);
      }
      // SCIENT-FORK:END
      // SCIENT-FORK:START — a startup sub-phase; only the first window shown in this process counts.
      if (!stayedHidden && Option.isSome(startupTiming)) yield* startupTiming.value.windowShown;
      // SCIENT-FORK:END
      // SCIENT-FORK:START — a shown app window ends running in the background.
      if (!stayedHidden) {
        yield* Ref.set(desktopState.background, false);
        windowRequestedInBackground = false;
        if (Option.isSome(backgroundFacts)) yield* backgroundFacts.value.windowShown;
      }
      // SCIENT-FORK:END
      yield* dismissConnectingSplash;
    });
    pendingMainReveals.set(window, revealWhenReady);
    // SCIENT-FORK:START — leave a normal foreground launch alone. A hidden window
    // must wait for the app, even when Electron paints its error page first.
    const waitForApp =
      (subscribe: RevealSubscription): RevealSubscription =>
      (fire) => {
        const ready = () => {
          if (firstLoadFailed && isAwaitingFirstReveal(window)) subscribe(ready);
          else fire();
        };
        subscribe(ready);
      };
    bindFirstRevealTrigger(revealSubscribers.map(waitForApp), () => {
      // SCIENT-FORK:END
      rendererReady = true;
      // SCIENT-FORK: on macOS even showInactive orders the window above the
      // user's work. Leave it painted and unthrottled until a Dock click or reveal.
      if (quietLaunch && quietWindow && environment.platform === "darwin") return;
      void runPromise(revealWhenReady);
    });

    // Desktop IPC only answers the main window, so register it before its renderer can call in.
    yield* electronWindow.setMain(window);
    // SCIENT-FORK:START — Electron keeps one listener per session, so it covers every open app window.
    const webContentsId = window.webContents.id;
    remoteRequestHeaderWindows.add(webContentsId);
    detachRemoteRequestHeaders ??= installMainWindowRemoteRequestHeaderPolicy(
      window.webContents.session,
      {
        desktopOrigin: getDesktopOrigin(environment.isDevelopment),
        mainWebContentsIds: remoteRequestHeaderWindows,
        appVersion: environment.appVersion,
        clerkFrontendApiHostname: DesktopClerk.desktopClerkFrontendApiHostname,
        devServerOrigin: Option.getOrUndefined(
          Option.map(environment.devServerUrl, (url) => url.origin),
        ),
        isDevelopment: environment.isDevelopment,
      },
    );
    // SCIENT-FORK:END
    loadApplication();
    // SCIENT-FORK:START — only foreground dev launches open detached DevTools automatically.
    if (environment.isDevelopment && !additionalWindow && !environment.quietDevLaunch) {
      window.webContents.openDevTools({ mode: "detach" });
    }
    // SCIENT-FORK:END

    window.on("closed", () => {
      closeThreadPopouts();
      if (!backendHasStarted) mainClosedDuringStartup = true;
      clearDevelopmentLoadRetry();
      clearBoundsPersist();
      // SCIENT-FORK:START — each app window flushes its own bounds; quitting flushes the main one.
      flushWindowBounds.delete(window);
      // SCIENT-FORK:END
      // SCIENT-FORK:START — Electron keeps one listener per session, so it covers every open app window.
      remoteRequestHeaderWindows.delete(webContentsId);
      if (remoteRequestHeaderWindows.size === 0) {
        detachRemoteRequestHeaders?.();
        detachRemoteRequestHeaders = null;
      }
      // SCIENT-FORK:END
      void runPromise(electronWindow.clearMain(Option.some(window)));
    });

    return Option.some(window);
  });

  const createMain = Effect.gen(function* () {
    const window = yield* createWindow();
    if (Option.isSome(window)) {
      mainClosedDuringStartup = false;
      yield* logWindowInfo("main window created");
    }
    return window;
    // SCIENT-FORK:START — New Window waits for a main window being created and opens beside it.
  }).pipe(windowCreation.withPermits(1), Effect.withSpan("desktop.window.createMain"));
  // SCIENT-FORK:END

  const ensureMain = Effect.gen(function* () {
    if (yield* Ref.get(desktopState.quitting)) return Option.none<Electron.BrowserWindow>();
    const existingWindow = yield* electronWindow.main;
    if (Option.isSome(existingWindow)) {
      return existingWindow;
    }
    return yield* createMain;
  }).pipe(mainWindowMutex.withPermits(1), Effect.withSpan("desktop.window.ensureMain"));

  const requireWindow = (window: Option.Option<Electron.BrowserWindow>) =>
    Option.match(window, {
      onNone: () => Effect.interrupt,
      onSome: Effect.succeed,
    });

  const revealOrCreateMain = Effect.gen(function* () {
    const window = yield* ensureMain.pipe(Effect.flatMap(requireWindow));
    yield* revealMain(window);
    return window;
  }).pipe(Effect.withSpan("desktop.window.revealOrCreateMain"));

  const waitingForBackend = Effect.gen(function* () {
    if (yield* Ref.get(backendReadyRef)) return false;
    return (yield* desktopSettings.get).localEnvironmentEnabled;
  });

  const createMainIfBackendReady = Effect.gen(function* () {
    if (yield* Ref.get(desktopState.quitting)) return;
    // SCIENT-FORK: running in the background opens no window on its own, only one asked for.
    if ((yield* Ref.get(desktopState.background)) && !windowRequestedInBackground) {
      if (Option.isSome(backgroundFacts)) yield* backgroundFacts.value.backendRestarted;
      return;
    }
    if (yield* waitingForBackend) return;
    yield* ensureMain;
  }).pipe(Effect.withSpan("desktop.window.createMainIfBackendReady"));

  // SCIENT-FORK:START — background-running analytics: a request that leaves no window at all,
  // with the backend ready, failed; a window still loading reports itself when shown.
  const settleBackgroundRequest = Effect.gen(function* () {
    if (Option.isNone(backgroundFacts) || (yield* Ref.get(desktopState.quitting))) return;
    if (!(yield* Ref.get(desktopState.background)) || !(yield* Ref.get(backendReadyRef))) return;
    if (Option.isNone(yield* electronWindow.currentMainOrFirst)) {
      yield* backgroundFacts.value.windowNotShown;
    }
  });
  // SCIENT-FORK:END

  const showConnectingSplash = Effect.gen(function* () {
    if (yield* Ref.get(desktopState.quitting)) return;
    if (quietLaunch) return;
    const existingSplash = yield* Ref.get(splashWindowRef);
    if (Option.isSome(existingSplash)) return;
    const existingWindow = yield* electronWindow.currentMainOrFirst;
    if (Option.isSome(existingWindow)) return;

    const shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
    if (yield* Ref.get(desktopState.quitting)) return;
    const splash = yield* electronWindow.create({
      width: 360,
      height: 220,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      frame: false,
      center: true,
      show: false,
      skipTaskbar: false,
      backgroundColor: getInitialWindowBackgroundColor(shouldUseDarkColors),
      title: environment.displayName,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (yield* Ref.get(desktopState.quitting)) {
      yield* electronWindow.destroyAll;
      return;
    }
    yield* rendererHistory.register(splash.webContents, { surface: "splash" });
    yield* Ref.set(splashWindowRef, Option.some(splash));
    let renderedUrl: string | undefined;
    const progressFiber = runFork(
      Effect.gen(function* () {
        if (splash.isDestroyed() || (yield* Ref.get(desktopState.quitting))) return;
        const progress = yield* Ref.get(desktopState.databaseMigrationProgress);
        // SCIENT-FORK:START — label the splash for the primary backend as configured now.
        const url = buildConnectingSplashDataUrl(
          shouldUseDarkColors,
          progress,
          yield* startupSplashLabel(desktopSettings, wslEnvironment),
        );
        // SCIENT-FORK:END
        if (url === renderedUrl) return;
        const loaded = yield* Effect.promise(() =>
          splash.loadURL(url).then(
            () => true,
            () => false,
          ),
        );
        if (loaded) renderedUrl = url;
      }).pipe(Effect.repeat(Schedule.spaced("1 second"))),
    );
    splash.once("closed", () => {
      runFork(
        Fiber.interrupt(progressFiber).pipe(
          Effect.andThen(Ref.set(splashWindowRef, Option.none())),
        ),
      );
    });
    splash.once("ready-to-show", () => {
      if (!splash.isDestroyed()) {
        splash.show();
      }
    });
    yield* logWindowInfo("connecting splash shown");
  }).pipe(
    Effect.catch((error) =>
      logWindowWarning("failed to show connecting splash", { message: error.message }),
    ),
    Effect.withSpan("desktop.window.showConnectingSplash"),
  );

  const dispatchRendererEvent = Effect.fn("desktop.window.dispatchRendererEvent")(function* (
    channel: string,
    payload: unknown,
    { reveal = true }: { readonly reveal?: boolean } = {},
  ) {
    if (yield* Ref.get(desktopState.quitting)) return;
    // Menu and capture actions target a single app window.
    const existingWindow = yield* electronWindow.main;
    if (Option.isNone(existingWindow) && (!reveal || (yield* waitingForBackend))) return;
    const window = Option.isSome(existingWindow) ? existingWindow : yield* ensureMain;
    if (Option.isNone(window) || window.value.isDestroyed()) return;
    const targetWindow = window.value;
    const send = Effect.sync(() => {
      if (targetWindow.isDestroyed()) return;
      if (Option.isNone(existingWindow) && payload === "open-settings") {
        // A new window starts listening only after this load, so its address carries the request.
        const url = `${getDesktopUrl(environment.isDevelopment)}#/settings`;
        void targetWindow.loadURL(url).catch(() => undefined);
        return;
      }
      targetWindow.webContents.send(channel, payload);
    });
    // Send before best-effort reveal; another process may refuse to yield foreground focus.
    const dispatch = reveal
      ? send.pipe(Effect.andThen(revealMain(targetWindow).pipe(Effect.ignoreCause)))
      : send;
    if (targetWindow.webContents.isLoadingMainFrame()) {
      targetWindow.webContents.once("did-finish-load", () => void runPromise(dispatch));
      return;
    }
    yield* dispatch;
  });

  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  yield* powerMonitor.onSimpleEvent("resume", () => {
    // SCIENT-FORK:START — each app window owns its connection. Wake them without taking focus.
    runFork(
      Effect.gen(function* () {
        if (yield* Ref.get(desktopState.quitting)) return;
        for (const window of yield* electronWindow.appWindows) {
          const wake = () => {
            if (!window.isDestroyed()) window.webContents.send(SYSTEM_RESUME_CHANNEL, undefined);
          };
          if (window.webContents.isLoadingMainFrame())
            window.webContents.once("did-finish-load", wake);
          else wake();
        }
      }),
    );
    // SCIENT-FORK:END
  });

  const activate = Effect.gen(function* () {
    const requestedDuringQuietLaunch = quietLaunch;
    quietLaunch = false;
    if (yield* Ref.get(desktopState.quitting)) return;
    // SCIENT-FORK:START — the person asked for a window; running in the background ends only
    // once one shows, so a failed attempt can be retried by launching Scient again.
    if (yield* Ref.get(desktopState.background)) {
      windowRequestedInBackground = true;
      if (Option.isSome(backgroundFacts)) yield* backgroundFacts.value.windowRequested;
    }
    // SCIENT-FORK:END
    // SCIENT-FORK:START — a notification can activate a different window from the last focused one.
    const target = yield* ActivationWindow;
    if (target?.isDestroyed()) return;
    const existingWindow = target ? Option.some(target) : yield* currentMainWindow;
    // SCIENT-FORK:END
    if (Option.isSome(existingWindow)) {
      // SCIENT-FORK:START — a foreground window may already have shown the error page.
      // Retry until the app itself loads.
      const reload = failedLoads.get(existingWindow.value);
      if (reload !== undefined) {
        failedLoads.delete(existingWindow.value);
        reload();
      }
      // SCIENT-FORK:END
      yield* revealMain(existingWindow.value);
      return;
    }
    if (mainClosedDuringStartup) {
      yield* ensureMain;
      return;
    }
    const backendReady = yield* Ref.get(backendReadyRef);
    if (!backendReady) {
      // SCIENT-FORK: give an early Dock click feedback while the backend starts.
      if (
        requestedDuringQuietLaunch &&
        environment.platform === "darwin" &&
        (yield* waitingForBackend)
      ) {
        // Serialize with main creation so the splash cannot appear after its dismissal.
        yield* windowCreation.withPermits(1)(showConnectingSplash);
        return;
      }
      const splash = yield* Ref.get(splashWindowRef);
      if (Option.isSome(splash)) {
        yield* electronWindow.reveal(splash.value);
        return;
      }
    }
    yield* createMainIfBackendReady;
  }).pipe(
    // SCIENT-FORK: background-running analytics.
    Effect.ensuring(settleBackgroundRequest),
    Effect.withSpan("desktop.window.activate"),
  );

  const service = DesktopWindow.of({
    createMain: createMain.pipe(Effect.flatMap(requireWindow)),
    ensureMain: ensureMain.pipe(Effect.flatMap(requireWindow)),
    revealOrCreateMain,
    prepareCaptureReveal: Effect.gen(function* () {
      const popout = yield* workingThreadPopout;
      if (Option.isSome(popout)) {
        yield* electronWindow.prepareReveal(popout.value);
        return;
      }
      const existingWindow = yield* currentMainWindow;
      if (Option.isSome(existingWindow) && !pendingMainReveals.has(existingWindow.value)) {
        yield* electronWindow.prepareReveal(existingWindow.value);
      }
    }),
    activate,
    activateForCapture: Effect.gen(function* () {
      const popout = yield* workingThreadPopout;
      yield* Option.isSome(popout) ? electronWindow.reveal(popout.value) : activate;
    }).pipe(Effect.withSpan("desktop.window.activateForCapture")),
    createMainIfBackendReady,
    showConnectingSplash,
    handleBackendReady: Effect.fn("desktop.window.handleBackendReady")(function* (httpBaseUrl) {
      backendHasStarted = true;
      yield* Ref.set(backendReadyRef, true);
      yield* logWindowInfo("backend ready", { source: "http", url: httpBaseUrl.href });
      if (Option.isSome(restartTiming)) yield* restartTiming.value.backendReady;
      // SCIENT-FORK:START — a startup sub-phase for this launch's startup timing.
      if (Option.isSome(startupTiming)) yield* startupTiming.value.backendReady;
      const isWindowlessQuiet =
        quietRelaunchMode === "windowless" ||
        ((yield* Ref.get(desktopState.background)) && !windowRequestedInBackground);
      if (Option.isSome(updateCoordinator)) {
        if (isWindowlessQuiet) {
          // Windowless quiet relaunch opens no renderer window; complete the adopted update
          // session once the backend is ready so Dock/tray activations open Scient normally.
          yield* updateCoordinator.value.completeWorkspaceUsable({ windowless: true });
        } else {
          yield* updateCoordinator.value.updateStage("restoring-workspace");
        }
      }
      // SCIENT-FORK:END
      if (!mainClosedDuringStartup) yield* createMainIfBackendReady;
    }),
    handleBackendNotReady: Ref.set(backendReadyRef, false).pipe(
      Effect.withSpan("desktop.window.handleBackendNotReady"),
    ),
    setQuietRelaunchMode: Effect.fn("desktop.window.setQuietRelaunchMode")(function* (mode) {
      quietRelaunchMode = mode;
      if (mode === null) {
        quietLaunch = false;
        return;
      }
      quietLaunch = true;
      if (mode === "windowless") {
        yield* Ref.set(desktopState.background, true);
      }
    }),
    // SCIENT-FORK:START — each app window flushes its own bounds; quitting flushes the main one.
    flushMainWindowBounds: electronWindow.main.pipe(
      Effect.flatMap((main) =>
        Option.isSome(main) ? (flushWindowBounds.get(main.value) ?? Effect.void) : Effect.void,
      ),
      Effect.withSpan("desktop.window.flushMainWindowBounds"),
    ),
    // SCIENT-FORK:END
    dispatchMenuAction: Effect.fn("desktop.window.dispatchMenuAction")(function* (action, options) {
      yield* Effect.annotateCurrentSpan({ action });
      yield* dispatchRendererEvent(MENU_ACTION_CHANNEL, action, options);
    }),
    dispatchSnapShotEvent: Effect.fn("desktop.window.dispatchSnapShotEvent")(function* (event) {
      yield* Effect.annotateCurrentSpan({
        event: event.type,
        captureId: "id" in event ? (event.id ?? null) : null,
      });
      const started = event.type === "started";
      const popout = started ? yield* workingThreadPopout : Option.none();
      yield* dispatchRendererEvent(SNAP_SHOT_EVENT_CHANNEL, event, {
        reveal: started && Option.isNone(popout),
      });
      if (Option.isSome(popout)) yield* electronWindow.reveal(popout.value);
    }),
    zoomMain: Effect.fn("desktop.window.zoomMain")(function* (direction) {
      yield* Effect.annotateCurrentSpan({ direction });
      const window = yield* electronWindow.main;
      if (Option.isNone(window) || window.value.isDestroyed()) {
        return;
      }
      yield* zoomWindow(window.value, direction);
    }),
    // SCIENT-FORK:START — each app window's page names its own pop-outs, so the owner scopes the name.
    allowThreadPopout: Effect.fn("desktop.window.allowThreadPopout")(
      function* (name, ownerWebContentsId) {
        yield* Effect.sync(() => {
          allowedThreadPopoutNames.add(threadPopoutKey(ownerWebContentsId, name));
        });
      },
    ),
    revealThreadPopout: Effect.fn("desktop.window.revealThreadPopout")(
      function* (name, ownerWebContentsId) {
        const popout = threadPopouts.get(threadPopoutKey(ownerWebContentsId, name));
        if (popout && !popout.isDestroyed()) yield* electronWindow.reveal(popout);
      },
    ),
    // SCIENT-FORK:END
    threadPopout: Effect.fn("desktop.window.threadPopout")(function* (name, ownerWebContentsId) {
      const popout = yield* Effect.sync(() =>
        threadPopouts.get(threadPopoutKey(ownerWebContentsId, name)),
      );
      return Option.filter(Option.fromNullishOr(popout), (open) => !open.isDestroyed());
    }),
    workingThreadPopout,
    runMainContentsCommand: Effect.fn("desktop.window.runMainContentsCommand")(function* (command) {
      yield* Effect.annotateCurrentSpan({ command });
      // SCIENT-FORK:START — reload callers share the renderer's pending-save barrier.
      if (command === "reload" || command === "forceReload") {
        yield* dispatchRendererEvent(
          MENU_ACTION_CHANNEL,
          command === "reload" ? "reload-main" : "force-reload-main",
          { reveal: false },
        );
        return;
      }
      // SCIENT-FORK:END
      // A focused OAuth popup must not receive the app's Reload command.
      const window = yield* electronWindow.main;
      if (Option.isNone(window) || window.value.isDestroyed()) return;
      const webContents = window.value.webContents;
      webContents.toggleDevTools();
    }),
    syncAppearance: Effect.gen(function* () {
      shouldUseDarkColors = yield* electronTheme.shouldUseDarkColors;
      yield* electronWindow.syncAllAppearance((window, { titleBarOverlay }) =>
        syncWindowAppearance(window, titleBarOverlay, shouldUseDarkColors, environment.platform),
      );
      // Chromium makes a pop-out's window, so ElectronWindow does not know it has an overlay.
      for (const popout of threadPopouts.values()) {
        yield* syncWindowAppearance(popout, true, shouldUseDarkColors, environment.platform);
      }
    }).pipe(Effect.withSpan("desktop.window.syncAppearance")),
    // SCIENT-FORK:START — several app windows share one desktop process.
    openNewWindow: Effect.fn("desktop.window.openNewWindow")(function* (route, options) {
      if (yield* Ref.get(desktopState.quitting)) return false;
      // Opening a window before backend confirmation can strand it on failed auth bootstrap.
      if (yield* waitingForBackend) {
        const splash = yield* Ref.get(splashWindowRef);
        if (Option.isSome(splash)) yield* electronWindow.reveal(splash.value);
        return false;
      }
      return yield* windowCreation.withPermits(1)(
        Effect.gen(function* () {
          const source = yield* electronWindow.main;
          const window = yield* createWindow({
            route: parseAppWindowRoute(route),
            cascadeFrom: Option.getOrUndefined(source),
            atCursor: options?.atCursor === true,
            dropPoint: options?.dropPoint,
          });
          if (Option.isNone(window)) return false;
          yield* electronWindow.setMain(window.value);
          yield* logWindowInfo("app window created", { additional: Option.isSome(source) });
          return true;
        }),
      );
    }),
    // SCIENT-FORK:END
  });
  // SCIENT-FORK:START — Command-Tab activates the app without a Dock reopen event (covers both
  // quiet dev launches and quiet background update relaunches).
  if (environment.platform === "darwin") {
    yield* electronApp.on("did-become-active", () => {
      if (quietLaunch) runFork(service.activate);
    });
  }
  return service;
  // SCIENT-FORK:END
});

export const layer = Layer.effect(DesktopWindow, make);

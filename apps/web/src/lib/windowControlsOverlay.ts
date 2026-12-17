import { useSyncExternalStore } from "react";

import { isElectron } from "~/env";

import { isMacPlatform, isWindowsPlatform } from "./utils";

const WCO_CLASS_NAME = "wco";
const ELECTRON_CLASS_NAME = "electron";
const ELECTRON_WINDOWS_CLASS_NAME = "electron-windows";
const ELECTRON_MACOS_CLASS_NAME = "electron-macos";
// The macOS topbar keeps its height at every zoom level; the overlay only reports where the buttons stand.
const MACOS_TITLEBAR_HEIGHT = 52;

interface WindowControlsOverlayLike {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
  addEventListener(type: "geometrychange", listener: EventListener): void;
  removeEventListener(type: "geometrychange", listener: EventListener): void;
}

interface NavigatorWithWindowControlsOverlay extends Navigator {
  readonly windowControlsOverlay?: WindowControlsOverlayLike;
}

function getWindowControlsOverlay(view?: Window): WindowControlsOverlayLike | null {
  const nav = view?.navigator ?? (typeof navigator === "undefined" ? undefined : navigator);
  return (nav as NavigatorWithWindowControlsOverlay | undefined)?.windowControlsOverlay ?? null;
}

/** Windows and Linux draw a caption strip over the page; macOS keeps its own topbar. */
function overlayCoversPage(overlay: WindowControlsOverlayLike | null): boolean {
  return overlay !== null && overlay.visible && !(isElectron && isMacPlatform(navigator.platform));
}

/** Height of the native caption strip drawn over the page, or 0 when the window has none. */
export function windowControlsOverlayHeight(view?: Window): number {
  const overlay = getWindowControlsOverlay(view);
  return overlay && overlayCoversPage(overlay) ? overlay.getTitlebarAreaRect().height : 0;
}

export function onWindowControlsOverlayGeometryChange(
  listener: () => void,
  view?: Window,
): () => void {
  const overlay = getWindowControlsOverlay(view);
  if (!overlay) {
    return () => {};
  }

  overlay.addEventListener("geometrychange", listener);
  return () => {
    overlay.removeEventListener("geometrychange", listener);
  };
}

/** The physical edge the overlay's buttons stand on, read from the free area it leaves. */
function overlayButtonsSide(overlay: WindowControlsOverlayLike | null): "left" | "right" | null {
  if (!overlay?.visible) return null;
  const area = overlay.getTitlebarAreaRect();
  if (area.x > 0) return "left";
  return area.x + area.width < window.innerWidth ? "right" : null;
}

export function syncDocumentWindowControlsOverlayClass(): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }

  const overlay = getWindowControlsOverlay();
  const root = document.documentElement;
  const update = () => {
    root.classList.toggle(WCO_CLASS_NAME, overlayCoversPage(overlay));
    const side = overlayButtonsSide(overlay);
    if (side) root.dataset.windowControlsSide = side;
    else delete root.dataset.windowControlsSide;
  };

  update();
  return onWindowControlsOverlayGeometryChange(update);
}

function subscribeTitlebarArea(listener: () => void): () => void {
  const overlay = getWindowControlsOverlay();
  overlay?.addEventListener("geometrychange", listener);
  return () => overlay?.removeEventListener("geometrychange", listener);
}

function getNativeTitlebarHeight(): number {
  if (isElectron && isMacPlatform(navigator.platform)) return MACOS_TITLEBAR_HEIGHT;
  const overlay = getWindowControlsOverlay();
  return overlay?.visible ? overlay.getTitlebarAreaRect().bottom : 0;
}

export function useNativeTitlebarHeight(): number {
  return useSyncExternalStore(subscribeTitlebarArea, getNativeTitlebarHeight, () => 0);
}

function getElectronPlatformClassNames(platform: string): readonly string[] {
  if (isWindowsPlatform(platform)) return [ELECTRON_CLASS_NAME, ELECTRON_WINDOWS_CLASS_NAME];
  if (isMacPlatform(platform)) return [ELECTRON_CLASS_NAME, ELECTRON_MACOS_CLASS_NAME];
  return [ELECTRON_CLASS_NAME];
}

export function syncDocumentElectronPlatformClasses(platform: string): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }

  const classNames = getElectronPlatformClassNames(platform);
  document.documentElement.classList.add(...classNames);
  return () => {
    document.documentElement.classList.remove(...classNames);
  };
}

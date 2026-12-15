import type { BrowserWindow, WebContents } from "electron";

// The guest stays attached to its original embedder when the native view changes windows.
export const previewOwners = new WeakMap<WebContents, BrowserWindow>();

export function activePreviewWindow(guest: WebContents) {
  const container = guest.hostWebContents;
  const owner = container && previewOwners.get(container);
  return owner && !owner.isDestroyed() && owner.isFocused() ? owner : undefined;
}

// A background agent press must never activate its window. Remember a transfer
// of keyboard focus until that same window next becomes active.
const pendingReturns = new WeakMap<WebContents, WebContents>();

export function deferAgentFocusReturn(guest: WebContents, host: WebContents) {
  if (guest.isDestroyed() || host.isDestroyed() || previewOwner(guest) !== host) return;
  if (guest.focusedFrame || guest.hostWebContents?.focusedFrame) pendingReturns.set(guest, host);
}

export function consumeAgentFocusReturn(guest: WebContents, host: WebContents) {
  const pending = pendingReturns.get(guest);
  pendingReturns.delete(guest);
  return pending === host;
}

/** Focus the app only if this guest still owns the keyboard in the foreground window. */
export function returnPreviewFocus(guest: WebContents, host: WebContents) {
  if (guest.isDestroyed() || activePreviewWindow(guest)?.webContents !== host) return;
  const container = guest.hostWebContents;
  if (
    (guest.isFocused() && guest.focusedFrame) ||
    (container && !container.isDestroyed() && container.isFocused() && container.focusedFrame)
  ) {
    host.focus();
  }
}

export function previewOwner(guest: WebContents | null | undefined): WebContents | null {
  const host = guest?.hostWebContents;
  if (!host) return null;
  const owner = previewOwners.get(host);
  if (!owner) return host;
  return owner.isDestroyed() ? null : owner.webContents;
}

/**
 * The app windows that host browser preview guests, and the window hosting each tab's guest. A
 * tab's host is recorded when its guest registers, because a guest can be destroyed before its
 * window's `closed` event fires.
 */
export class PreviewHostWindows {
  readonly #windows = new Set<BrowserWindow>();
  readonly #tabHosts = new Map<string, BrowserWindow>();

  get windows(): ReadonlyArray<BrowserWindow> {
    return [...this.#windows];
  }

  has(window: BrowserWindow): boolean {
    return this.#windows.has(window);
  }

  add(window: BrowserWindow): void {
    this.#windows.add(window);
  }

  /**
   * Forgets a closed window. Returns the tabs it hosted while another live window stays open,
   * `"last"` once none does, or `undefined` when the window was already forgotten.
   */
  close(window: BrowserWindow): ReadonlySet<string> | "last" | undefined {
    if (!this.#windows.delete(window)) return undefined;
    if (![...this.#windows].some((other) => !other.isDestroyed())) {
      this.#windows.clear();
      return "last";
    }
    const hostedTabIds = new Set<string>();
    for (const [tabId, host] of this.#tabHosts) {
      if (host === window) hostedTabIds.add(tabId);
    }
    return hostedTabIds;
  }

  /** The live registered window whose renderer embeds `guest`. */
  hostOf(guest: WebContents | null | undefined): BrowserWindow | undefined {
    if (!guest || guest.isDestroyed()) return undefined;
    return [...this.#windows].find(
      (window) => !window.isDestroyed() && previewOwner(guest) === window.webContents,
    );
  }

  setTabHost(tabId: string, window: BrowserWindow | undefined): void {
    if (window === undefined) this.#tabHosts.delete(tabId);
    else this.#tabHosts.set(tabId, window);
  }

  forgetTab(tabId: string): void {
    this.#tabHosts.delete(tabId);
  }

  /** A tab registered before any app window has no host to close. */
  isTabHostClosed(tabId: string): boolean {
    const host = this.#tabHosts.get(tabId);
    return host !== undefined && !this.#windows.has(host);
  }
}

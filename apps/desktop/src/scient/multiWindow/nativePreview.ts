// oxlint-disable effecttsgo/global-timers -- A detached native view lives across IPC requests until reclaimed or expired.
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import * as Electron from "electron";
import { PREVIEW_SURFACE_CHANNEL } from "../../ipc/channels.ts";
import { PREVIEW_WEBVIEW_PREFERENCES } from "../../preview/WebviewPreferences.ts";
import { holdGuestUnthrottled } from "./guestThrottling.ts";
import {
  activePreviewWindow,
  consumeAgentFocusReturn,
  previewOwners,
  returnPreviewFocus,
} from "./previewHostWindows.ts";
import {
  choosePreviewTab,
  focusPreviewWindow,
  forgetPreviewTab,
  showPreviewTab,
  usePreviewTab,
} from "./previewTabs.ts";

type Request = Parameters<NonNullable<DesktopBridge["previewSurface"]>>[0];
interface Surface {
  view: Electron.WebContentsView;
  partition: string;
  owner: Electron.BrowserWindow;
  lease: string;
  visible: boolean;
  /** The guest's last real page size in DIPs, which a parked view keeps. */
  page: { width: number; height: number };
  /** Drawn for capture with one pixel inside the window, which never takes the person's input. */
  parked: boolean;
  ready: Promise<Electron.WebContents>;
  guest?: Electron.WebContents;
  expiry?: ReturnType<typeof setTimeout> | undefined;
  closed: () => void;
}
const surfaces = new Map<string, Surface>();

/** Told after a tab's page moved or changed size inside its frame. */
export const previewSurfaceLayouts = new Set<(tabId: string) => void>();

/** Scient's own frame around a tab's page, where overlays the site can't read are drawn. */
export function previewSurfaceFrame(tabId: string, guest: Electron.WebContents) {
  const surface = surfaces.get(tabId);
  return surface?.guest === guest && !surface.view.webContents.isDestroyed()
    ? surface.view.webContents
    : undefined;
}

const watchedHosts = new WeakSet<Electron.WebContents>();

/**
 * Chromium neither draws nor captures a view wholly outside its window, and rasters a guest only
 * about as far as its host's viewport reaches, so a small view would shrink the page's captures.
 * A parked view keeps the page's full size with only its last pixel inside the window, at the
 * content area's top-left corner, where the window's rounded corner hides it.
 */
function parkedPreviewBounds(page: { readonly width: number; readonly height: number }) {
  const width = Math.max(1, page.width);
  const height = Math.max(1, page.height);
  return { x: 1 - width, y: 1 - height, width, height };
}

function releaseSurface(current: Surface) {
  current.lease = "";
  current.visible = false;
  current.view.setVisible(false);
  clearTimeout(current.expiry);
  current.expiry = setTimeout(current.closed, 15000);
}

// A reload can skip React cleanup. Drop the native layer immediately and let the
// next document reclaim its live guest during the same grace period as a move.
function watchRenderer(owner: Electron.BrowserWindow) {
  const host = owner.webContents;
  if (watchedHosts.has(host)) return;
  watchedHosts.add(host);
  const release = () => {
    for (const surface of surfaces.values()) {
      if (surface.owner.webContents === host && surface.lease) releaseSurface(surface);
    }
  };
  // The app cancels external links in will-navigate, after navigation starts.
  // Only a committed main-frame load invalidates the renderer's leases.
  host.on("did-navigate", release);
  if (owner.isFocused()) focusPreviewWindow(owner);
  owner.on("focus", () => {
    focusPreviewWindow(owner);
    for (const surface of surfaces.values()) {
      if (surface.owner !== owner || !surface.guest) continue;
      const pending = consumeAgentFocusReturn(surface.guest, host);
      if (pending || !surface.visible) returnPreviewFocus(surface.guest, host);
    }
  });
  host.on("render-process-gone", release);
}

export function disposePreviewSurface(tabId: string) {
  const current = surfaces.get(tabId);
  if (!current) return;
  surfaces.delete(tabId);
  forgetPreviewTab(tabId);
  clearTimeout(current.expiry);
  current.owner.off("closed", current.closed);
  if (!current.owner.isDestroyed()) current.owner.contentView.removeChildView(current.view);
  if (!current.view.webContents.isDestroyed()) current.view.webContents.close();
}

/** A guest whose first page never comes stops running as a shown page after this. */
const FIRST_PAGE_MS = 15_000;

/**
 * A new tab's host and guest are hidden until the guest has attached, and on Windows Chromium
 * runs a hidden page's process at idle priority. On a busy computer the tab then misses the
 * server's attach limit. The guest runs as a shown page does until its first page is there.
 */
function startUnthrottled(guest: Electron.WebContents) {
  const end = () => {
    clearTimeout(timer);
    if (guest.isDestroyed()) return;
    guest.off("dom-ready", ready);
    holdGuestUnthrottled(guest, "first-page", false);
  };
  // The guest passes through about:blank, whose process is not its page's.
  const ready = () => {
    if (guest.getURL() !== "about:blank") end();
  };
  const timer = setTimeout(end, FIRST_PAGE_MS);
  holdGuestUnthrottled(guest, "first-page", true);
  guest.on("dom-ready", ready);
  guest.once("destroyed", end);
}

// Electron destroys a <webview> with its embedding document. Move the sandboxed document
// between native windows so the guest, its debugger and its navigation stack stay alive.
function createSurface(
  owner: Electron.BrowserWindow,
  tabId: string,
  lease: string,
  partition: string,
  src: string,
  layout: Request["layout"],
): Surface {
  const view = new Electron.WebContentsView({
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true,
      backgroundThrottling: false,
    },
  });
  view.setVisible(false);
  const zoom = owner.webContents.getZoomFactor();
  const page = {
    width: Math.round((layout?.pageWidth || 1280) * zoom),
    height: Math.round((layout?.pageHeight || 800) * zoom),
  };
  const width = page.width + "px";
  const height = page.height + "px";
  const frame = view.webContents;
  const closed = () => disposePreviewSurface(tabId);
  const { promise, resolve, reject } = Promise.withResolvers<Electron.WebContents>();
  const current: Surface = {
    view,
    partition,
    owner,
    lease,
    visible: false,
    page,
    parked: false,
    ready: promise,
    closed,
  };
  surfaces.set(tabId, current);
  owner.once("closed", closed);
  owner.contentView.addChildView(view);
  previewOwners.set(frame, owner);
  // The preference above keeps the host unthrottled but does not wake a view that is already
  // hidden, so its process would start at idle priority too (see startUnthrottled). Setting
  // the switch as the load starts wakes it. The host is static and stays unthrottled.
  frame.once("did-start-navigation", () => frame.setBackgroundThrottling(false));
  frame.setWindowOpenHandler(() => ({ action: "deny" }));
  frame.on("will-navigate", (event) => event.preventDefault());
  // A click on a parked view's one pixel reaches no page (its host ignores pointers), and
  // the keyboard focus the click moved goes back to the app.
  frame.on("focus", () => {
    if (current.parked && !current.owner.isDestroyed()) current.owner.webContents.focus();
  });
  frame.once("destroyed", () => reject(new Error("Browser container closed")));
  frame.on("will-attach-webview", (event, preferences, params) => {
    if (current.guest || current.owner.isDestroyed() || params.partition !== partition) {
      event.preventDefault();
    } else {
      // Apply exactly the same partition checks, preload, zoom and passkey policy.
      current.owner.webContents.emit("will-attach-webview", event, preferences, params);
    }
    if (event.defaultPrevented) reject(new Error("Browser attachment declined"));
  });
  frame.once("did-attach-webview", (event, guest) => {
    current.guest = guest;
    startUnthrottled(guest);
    showPreviewTab({ tabId, guest, window: current.owner });
    choosePreviewTab(tabId, layout?.selected === true);
    guest.on("input-event", (_event, input) => {
      if (input.type === "mouseDown" && current.lease && !current.owner.isDestroyed()) {
        usePreviewTab(tabId);
        consumeAgentFocusReturn(guest, current.owner.webContents);
        current.owner.webContents.send(PREVIEW_SURFACE_CHANNEL, current.lease);
      }
    });
    current.owner.webContents.emit("did-attach-webview", event, guest);
    guest.once("render-process-gone", () => {
      if (surfaces.get(tabId) === current) closed();
    });
    // The host sends the guest its size from its own queue, which can run late. Wait for
    // that queue, or an agent could press a button while its page is still 0 x 0.
    frame.executeJavaScript("void 0").then(() => resolve(guest), reject);
  });
  // The host is static. No app preload or user-provided HTML runs here.
  // A hidden host is not laid out on its own, and a guest attached before layout stays
  // 0 x 0 until it is shown. The view's bounds can reach the host too late to prevent that,
  // so size the page here and read its box, which forces the layout, before it attaches.
  const html =
    '<body style="margin:0;overflow:hidden"><webview allowpopups style="position:absolute;inset:0;transform-origin:top left;width:100%;height:100%"></webview>' +
    '<div id="overlay" style="position:absolute;inset:0;pointer-events:none;transform-origin:top left">' +
    '<span hidden style="position:absolute;top:12px;left:12px;border-radius:18px;background:#202123ed;color:white;padding:6px 10px;font:500 11px system-ui"></span>' +
    '<svg width="22" height="22" style="opacity:0;transition:transform 150ms ease-out,opacity 150ms ease-out"><path d="M1 1 L8 19 L11 12 L19 8 Z" stroke="#222" stroke-width="1.8" stroke-linejoin="round" fill="white"/></svg></div></body>';
  void frame
    .loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
    .then(() =>
      frame.executeJavaScript(`{
     const page=document.querySelector("webview");
     page.setAttribute("webpreferences",${JSON.stringify(PREVIEW_WEBVIEW_PREFERENCES)});
     page.partition=${JSON.stringify(partition)};
     Object.assign(page.style,${JSON.stringify({ width, height })});
     page.getBoundingClientRect();
     page.src=${JSON.stringify(src)};
     void 0;
   }`),
    )
    .catch(reject);
  return current;
}

export async function updatePreviewSurface(
  owner: Electron.BrowserWindow,
  request: Request,
): Promise<number | string> {
  const { tabId, action, lease, partition, src, layout } = request;
  let current = surfaces.get(tabId);
  if (action === "mount" && partition && src) {
    if (
      current &&
      (current.partition !== partition ||
        current.guest?.isDestroyed() ||
        current.view.webContents.isDestroyed())
    ) {
      disposePreviewSurface(tabId);
      current = undefined;
    }
    watchRenderer(owner);
    current ??= createSurface(owner, tabId, lease, partition, src, layout);
    clearTimeout(current.expiry);
    current.lease = lease;
    if (current.owner !== owner) {
      current.owner.off("closed", current.closed);
      current.visible = false;
      current.view.setVisible(false);
      if (!current.owner.isDestroyed()) current.owner.contentView.removeChildView(current.view);
      current.owner = owner;
      owner.once("closed", current.closed);
      previewOwners.set(current.view.webContents, owner);
      owner.contentView.addChildView(current.view);
      if (current.guest) showPreviewTab({ tabId, guest: current.guest, window: owner });
    }
    try {
      const guest = await current.ready;
      return current.lease === lease && !guest.isDestroyed() ? guest.id : 0;
    } catch {
      if (surfaces.get(tabId) === current) disposePreviewSurface(tabId);
      return 0;
    }
  }
  // Old layout observers and cleanup can race the destination's mount.
  if (!current || current.owner !== owner || current.lease !== lease) return 0;
  const { view, guest } = current;
  if (action === "release") {
    releaseSurface(current);
  } else if (action === "cover" && view.getVisible()) {
    // Keep the last frame behind renderer overlays, only in the owning renderer and in memory.
    const image = await view.webContents.capturePage();
    if (current.owner !== owner || current.lease !== lease || surfaces.get(tabId) !== current)
      return 0;
    return image.isEmpty()
      ? 0
      : image.resize({ width: Math.min(1600, image.getSize().width) }).toDataURL();
  } else if (action === "focus") {
    if (current.visible && guest && !guest.isDestroyed() && activePreviewWindow(guest)) {
      consumeAgentFocusReturn(guest, owner.webContents);
      guest.focus();
    }
  } else if (layout && action === "layout") {
    const zoom = owner.webContents.getZoomFactor();
    const px = (value: number) => Math.round(value * zoom);
    // Keep the guest compositing for a recording, PiP or background agent, unscaled so its
    // captures are sharp, and nearly transparent so translucent themes never show it.
    const parked = !layout.visible && layout.drawing;
    current.visible = layout.visible;
    choosePreviewTab(tabId, layout.selected === true);
    current.parked = parked;
    if (!layout.visible && guest) returnPreviewFocus(guest, owner.webContents);
    // A slot that is not displayed measures 0. Its page keeps the last real size.
    const measured = layout.pageWidth > 0 && layout.pageHeight > 0;
    if (measured) current.page = { width: px(layout.pageWidth), height: px(layout.pageHeight) };
    view.setBounds(
      parked
        ? parkedPreviewBounds(current.page)
        : {
            x: px(layout.x),
            y: px(layout.y),
            width: Math.max(1, px(layout.width)),
            height: Math.max(1, px(layout.height)),
          },
    );
    const style = {
      left: parked ? "0px" : px(layout.left) + "px",
      top: parked ? "0px" : px(layout.top) + "px",
      ...(measured ? { width: current.page.width + "px", height: current.page.height + "px" } : {}),
      transform: parked ? "none" : "scale(" + layout.scale + ")",
    };
    // Paint the app's non-interactive overlays in the sandboxed host, never in
    // the site. Only plain text and numeric positions cross the boundary.
    const { pointer, agentLabel } = layout;
    void view.webContents
      .executeJavaScript(
        `{
          const page = document.querySelector("webview");
          Object.assign(page.style,${JSON.stringify(style)});
          page.getBoundingClientRect(); // A hidden host resizes its guest only when laid out.
          document.body.style.opacity = ${parked ? '"0.01"' : '""'};
          document.body.style.pointerEvents = ${parked ? '"none"' : '""'};
          const overlay = document.getElementById("overlay");
          overlay.style.transform = "scale(" + ${zoom} + ")";
          const label = overlay.querySelector("span");
          label.textContent = ${JSON.stringify(agentLabel ?? "")};
          label.hidden = !label.textContent;
          const cursor = overlay.querySelector("svg");
          const point = ${JSON.stringify(pointer ?? null)};
          cursor.style.opacity = point?.opacity ?? 0;
          if (point) {
            cursor.style.transform = "translate(" + point.x + "px," + point.y + "px)";
            if (point.click >= 0 && cursor.dataset.click !== String(point.click)) {
              cursor.dataset.click = String(point.click);
              cursor.animate([{scale:1},{scale:0.65},{scale:1}], 220);
            }
          }
          void 0;
        }`,
      )
      .catch(() => {});
    view.setVisible(layout.visible || parked);
    for (const listener of previewSurfaceLayouts) listener(tabId);
  }
  return guest && !guest.isDestroyed() ? guest.id : 0;
}

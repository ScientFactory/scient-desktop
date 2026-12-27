import * as NodeEvents from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { expect, it, vi } from "vite-plus/test";
import { holdGuestUnthrottled } from "./guestThrottling.ts";
import { disposePreviewSurface, updatePreviewSurface } from "./nativePreview.ts";
import { deferAgentFocusReturn, previewOwner } from "./previewHostWindows.ts";

const mocks = vi.hoisted(() => ({
  views: [] as {
    setBounds: ReturnType<typeof vi.fn>;
    setVisible: ReturnType<typeof vi.fn>;
    webContents: NodeEvents.EventEmitter & {
      close: ReturnType<typeof vi.fn>;
      executeJavaScript: ReturnType<typeof vi.fn>;
      setBackgroundThrottling: ReturnType<typeof vi.fn>;
    };
  }[],
}));
vi.mock("electron", () => ({
  WebContentsView: class {
    setBounds = vi.fn();
    setVisible = vi.fn();
    webContents = Object.assign(new NodeEvents.EventEmitter(), {
      close: vi.fn(),
      isDestroyed: () => false,
      isFocused: () => false,
      setWindowOpenHandler: vi.fn(),
      setBackgroundThrottling: vi.fn(),
      loadURL: async () => {},
      executeJavaScript: vi.fn(async () => {}),
    });
    constructor() {
      mocks.views.push(this);
    }
  },
}));
function page(id: number) {
  return Object.assign(new NodeEvents.EventEmitter(), {
    id,
    url: "about:blank",
    getURL() {
      return this.url;
    },
    isDestroyed: () => false,
    setBackgroundThrottling: vi.fn(),
  });
}
function appWindow() {
  return Object.assign(new NodeEvents.EventEmitter(), {
    webContents: Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      getZoomFactor: () => 1.5,
      send: vi.fn(),
      focus: vi.fn(),
    }),
    isDestroyed: () => false,
    isFocused: vi.fn(() => true),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  }) as unknown as BrowserWindow;
}
it("moves a single guest and ignores the old window's delayed release and close", async () => {
  const a = appWindow(),
    b = appWindow();
  const mount = {
    action: "mount",
    lease: "a",
    tabId: "page",
    partition: "persist:test",
    src: "about:blank",
  } as const;
  const ready = updatePreviewSurface(a, mount);
  const view = mocks.views[0]!;
  const guest = Object.assign(page(47), {
    focus: vi.fn(),
    isFocused: () => true,
    focusedFrame: {},
    hostWebContents: view.webContents,
  }) as unknown as WebContents;
  view.webContents.emit("did-attach-webview", {}, guest);
  expect(await ready).toBe(47);
  expect(previewOwner(guest)).toBe(a.webContents);
  expect(await updatePreviewSurface(b, { ...mount, lease: "b" })).toBe(47);
  expect(mocks.views).toHaveLength(1);
  expect(previewOwner(guest)).toBe(b.webContents);
  expect(a.contentView.removeChildView).toHaveBeenCalledWith(view);
  expect(b.contentView.addChildView).toHaveBeenCalledWith(view);
  view.setVisible.mockClear();
  await updatePreviewSurface(a, { ...mount, action: "release" });
  a.emit("closed");
  expect(view.setVisible).not.toHaveBeenCalled();
  expect(view.webContents.close).not.toHaveBeenCalled();
  vi.mocked(b.isFocused).mockReturnValue(false);
  const layout = {
    visible: false,
    drawing: true,
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    top: 0,
    left: 0,
    pageWidth: 200,
    pageHeight: 100,
    scale: 1,
  };
  const presentation = { ...mount, lease: "b", action: "layout", layout } as const;
  await updatePreviewSurface(b, presentation);
  expect(view.setBounds).toHaveBeenCalledWith({ x: -299, y: -149, width: 300, height: 150 });
  expect(view.setVisible).toHaveBeenCalledWith(true);
  expect(b.webContents.focus).not.toHaveBeenCalled();
  vi.mocked(b.isFocused).mockReturnValue(true);
  b.emit("focus");
  expect(b.webContents.focus).toHaveBeenCalledOnce();
  await updatePreviewSurface(b, { ...mount, action: "focus", lease: "b" });
  expect(guest.focus).not.toHaveBeenCalled();
  view.setVisible.mockClear();
  b.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  expect(view.setVisible).not.toHaveBeenCalled();
  // A canceled external navigation never commits. Layout must still use the same lease.
  b.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  b.webContents.emit("will-navigate", { preventDefault: vi.fn() });
  expect(view.setVisible).not.toHaveBeenCalled();
  expect(
    await updatePreviewSurface(b, { ...presentation, layout: { ...layout, visible: true } }),
  ).toBe(47);
  await updatePreviewSurface(b, { ...mount, action: "focus", lease: "b" });
  expect(guest.focus).toHaveBeenCalledOnce();
  // A toast clips the visible page without taking keyboard focus.
  await updatePreviewSurface(b, {
    ...presentation,
    layout: { ...layout, visible: true, drawing: false, y: 40, height: 60, top: -40 },
  });
  expect(view.setVisible).toHaveBeenLastCalledWith(true);
  expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 60, width: 300, height: 90 });
  b.emit("focus");
  expect(b.webContents.focus).toHaveBeenCalledOnce();
  await updatePreviewSurface(b, presentation);
  expect(b.webContents.focus).toHaveBeenCalledTimes(2);
  await updatePreviewSurface(b, { ...presentation, layout: { ...layout, visible: true } });
  deferAgentFocusReturn(guest, b.webContents);
  b.emit("focus");
  b.emit("focus");
  expect(b.webContents.focus).toHaveBeenCalledTimes(3);
  deferAgentFocusReturn(guest, b.webContents);
  (guest as NodeEvents.EventEmitter).emit("input-event", {}, { type: "mouseDown" });
  b.emit("focus");
  expect(b.webContents.focus).toHaveBeenCalledTimes(3);
  view.setVisible.mockClear();
  b.webContents.emit("did-navigate");
  expect(view.setVisible).toHaveBeenCalledWith(false);
  expect(await updatePreviewSurface(b, { ...mount, action: "focus", lease: "b" })).toBe(0);
  expect(await updatePreviewSurface(b, { ...mount, lease: "reloaded" })).toBe(47);
  b.webContents.emit("render-process-gone");
  expect(view.setVisible).toHaveBeenCalledTimes(2);
  disposePreviewSurface("page");
  expect(view.webContents.close).toHaveBeenCalledOnce();
});

it("sizes the hidden page at the owner's zoom and keeps that size while undisplayed", async () => {
  const owner = appWindow();
  const id = { tabId: "hidden", lease: "a" };
  const layout = {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    visible: false,
    drawing: false,
    pageWidth: 720,
    pageHeight: 480,
    width: 360,
    height: 240,
    scale: 0.5,
  };
  const ready = updatePreviewSurface(owner, {
    ...id,
    action: "mount",
    partition: "test",
    src: "about:blank",
    layout,
  });
  const view = mocks.views.at(-1)!;
  try {
    view.webContents.emit("did-attach-webview", {}, page(48));
    await ready;
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
    expect(view.webContents.executeJavaScript).toHaveBeenCalledWith(
      expect.stringContaining('{"width":"1080px","height":"720px"}'),
    );
    const layoutScript = async (pageWidth: number, pageHeight: number) => {
      await updatePreviewSurface(owner, {
        ...id,
        action: "layout",
        layout: { ...layout, pageWidth, pageHeight },
      });
      return view.webContents.executeJavaScript.mock.lastCall?.[0];
    };
    expect(await layoutScript(400, 200)).toContain('"width":"600px","height":"300px"');
    expect(await layoutScript(0, 0)).not.toContain('"width":');
  } finally {
    disposePreviewSurface("hidden");
  }
});

it("parks a drawing page inside the window at its full size, unscaled and nearly transparent", async () => {
  const owner = appWindow();
  const id = { tabId: "parked", lease: "a" };
  const layout = {
    x: 40,
    y: 60,
    top: 0,
    left: 0,
    visible: false,
    drawing: true,
    pageWidth: 800,
    pageHeight: 600,
    width: 400,
    height: 300,
    scale: 0.5,
  };
  const ready = updatePreviewSurface(owner, {
    ...id,
    action: "mount",
    partition: "test",
    src: "about:blank",
    layout,
  });
  const view = mocks.views.at(-1)!;
  try {
    view.webContents.emit("did-attach-webview", {}, page(49));
    await ready;
    const park = async (pageWidth: number, pageHeight: number) => {
      await updatePreviewSurface(owner, {
        ...id,
        action: "layout",
        layout: { ...layout, pageWidth, pageHeight },
      });
      return {
        bounds: view.setBounds.mock.lastCall?.[0],
        script: String(view.webContents.executeJavaScript.mock.lastCall?.[0]),
      };
    };
    const parked = await park(800, 600);
    // A view wholly outside the window is neither drawn nor captured; a smaller one shrinks
    // the guest's raster. One pixel of the full-size page stays at the content's corner.
    expect(parked.bounds).toEqual({ x: -1199, y: -899, width: 1200, height: 900 });
    expect(parked.bounds.x + parked.bounds.width).toBe(1);
    expect(parked.bounds.y + parked.bounds.height).toBe(1);
    expect(view.setVisible).toHaveBeenLastCalledWith(true);
    expect(parked.script).toContain('"transform":"none"');
    expect(parked.script).toContain('"left":"0px","top":"0px"');
    expect(parked.script).toContain('opacity = "0.01"');
    // The one pixel inside the window takes no click to the page, and gives the keyboard back.
    expect(parked.script).toContain('pointerEvents = "none"');
    view.webContents.emit("focus");
    expect(owner.webContents.focus).toHaveBeenCalledOnce();
    // An undisplayed slot measures 0; the page keeps the size it last had.
    expect((await park(0, 0)).bounds).toEqual(parked.bounds);
    await updatePreviewSurface(owner, {
      ...id,
      action: "layout",
      layout: { ...layout, visible: true },
    });
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 60, y: 90, width: 600, height: 450 });
    expect(String(view.webContents.executeJavaScript.mock.lastCall?.[0])).toContain('opacity = ""');
    // A shown page keeps the focus the person gives it.
    view.webContents.emit("focus");
    expect(owner.webContents.focus).toHaveBeenCalledOnce();
  } finally {
    disposePreviewSurface("parked");
  }
});

it("runs a new tab's hidden host and guest as shown pages until the first page is there", async () => {
  vi.useFakeTimers();
  const owner = appWindow();
  const open = async (tabId: string, id: number) => {
    const ready = updatePreviewSurface(owner, {
      tabId,
      lease: "a",
      action: "mount",
      partition: "test",
      src: "https://example.com/",
    });
    const host = mocks.views.at(-1)!.webContents;
    host.emit("did-start-navigation");
    expect(host.setBackgroundThrottling.mock.calls).toEqual([[false]]);
    const guest = page(id);
    host.emit("did-attach-webview", {}, guest);
    await ready;
    return guest;
  };
  try {
    const guest = await open("first", 50);
    guest.emit("dom-ready");
    expect(guest.setBackgroundThrottling.mock.calls).toEqual([[false]]);
    guest.url = "https://example.com/";
    guest.emit("dom-ready");
    expect(guest.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
    guest.emit("dom-ready");
    vi.advanceTimersByTime(15_000);
    expect(guest.setBackgroundThrottling).toHaveBeenCalledTimes(2);

    // A recording that starts meanwhile keeps the page running when the first page's time is
    // up, and one that stops first leaves it running until then.
    const recorded = await open("recorded", 51);
    holdGuestUnthrottled(recorded as unknown as WebContents, "frame-capture", true);
    vi.advanceTimersByTime(15_000);
    expect(recorded.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
    holdGuestUnthrottled(recorded as unknown as WebContents, "frame-capture", false);
    expect(recorded.setBackgroundThrottling).toHaveBeenLastCalledWith(true);

    const stopped = await open("stopped", 52);
    holdGuestUnthrottled(stopped as unknown as WebContents, "frame-capture", true);
    holdGuestUnthrottled(stopped as unknown as WebContents, "frame-capture", false);
    expect(stopped.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
    vi.advanceTimersByTime(15_000);
    expect(stopped.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  } finally {
    disposePreviewSurface("first");
    disposePreviewSurface("recorded");
    disposePreviewSurface("stopped");
    vi.useRealTimers();
  }
});

import * as NodeEvents from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { expect, it, vi } from "vite-plus/test";
import { disposePreviewSurface, updatePreviewSurface } from "./nativePreview.ts";
import { deferAgentFocusReturn, previewOwner } from "./previewHostWindows.ts";

const mocks = vi.hoisted(() => ({
  views: [] as {
    setBounds: ReturnType<typeof vi.fn>;
    setVisible: ReturnType<typeof vi.fn>;
    webContents: NodeEvents.EventEmitter & { close: ReturnType<typeof vi.fn> };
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
      loadURL: async () => {},
      executeJavaScript: async () => {},
    });
    constructor() {
      mocks.views.push(this);
    }
  },
}));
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
  const guest = Object.assign(new NodeEvents.EventEmitter(), {
    id: 47,
    focus: vi.fn(),
    isFocused: () => true,
    focusedFrame: {},
    hostWebContents: view.webContents,
    isDestroyed: () => false,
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
  expect(view.setBounds).toHaveBeenCalledWith({ x: -300, y: -150, width: 300, height: 150 });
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

it("sizes the hidden page before attaching it at the owner's zoom", async () => {
  const owner = appWindow();
  const ready = updatePreviewSurface(owner, {
    tabId: "hidden",
    lease: "a",
    action: "mount",
    partition: "test",
    src: "about:blank",
    layout: {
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
    },
  });
  const view = mocks.views.at(-1)!;
  try {
    view.webContents.emit(
      "did-attach-webview",
      {},
      Object.assign(new NodeEvents.EventEmitter(), { id: 48, isDestroyed: () => false }),
    );
    await ready;
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
    expect(view.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 1080, height: 720 });
    expect(view.setBounds).toHaveBeenCalledBefore(vi.mocked(owner.contentView.addChildView));
  } finally {
    disposePreviewSurface("hidden");
  }
});

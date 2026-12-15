import * as NodeEvents from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { expect, it, vi } from "vite-plus/test";
import { disposePreviewSurface, updatePreviewSurface } from "./nativePreview.ts";
import { previewOwner } from "./previewHostWindows.ts";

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
    webContents: Object.assign(new NodeEvents.EventEmitter(), { getZoomFactor: () => 1.5 }),
    isDestroyed: () => false,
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
  await updatePreviewSurface(b, {
    ...mount,
    lease: "b",
    action: "layout",
    layout: {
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
    },
  });
  expect(view.setBounds).toHaveBeenCalledWith({ x: -300, y: -150, width: 300, height: 150 });
  expect(view.setVisible).toHaveBeenCalledWith(true);
  view.setVisible.mockClear();
  b.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  expect(view.setVisible).not.toHaveBeenCalled();
  b.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  expect(view.setVisible).toHaveBeenCalledWith(false);
  expect(await updatePreviewSurface(b, { ...mount, action: "focus", lease: "b" })).toBe(0);
  expect(await updatePreviewSurface(b, { ...mount, lease: "reloaded" })).toBe(47);
  b.webContents.emit("render-process-gone");
  expect(view.setVisible).toHaveBeenCalledTimes(2);
  disposePreviewSurface("page");
  expect(view.webContents.close).toHaveBeenCalledOnce();
});

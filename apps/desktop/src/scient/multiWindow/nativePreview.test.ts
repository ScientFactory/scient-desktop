import * as NodeEvents from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { expect, it, vi } from "vite-plus/test";
import { disposePreviewSurface, updatePreviewSurface } from "./nativePreview.ts";
import { previewOwner } from "./previewHostWindows.ts";

const mocks = vi.hoisted(() => ({
  views: [] as {
    setVisible: ReturnType<typeof vi.fn>;
    webContents: NodeEvents.EventEmitter & { close: ReturnType<typeof vi.fn> };
  }[],
}));
vi.mock("electron", () => ({
  WebContentsView: class {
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
    webContents: new NodeEvents.EventEmitter(),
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
  disposePreviewSurface("page");
  expect(view.webContents.close).toHaveBeenCalledOnce();
});

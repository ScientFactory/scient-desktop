import * as NodeVM from "node:vm";

import type * as Electron from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

/** A window that reserves room as Electron does and a page that sees it in whole CSS pixels. */
function makeWindow(input: {
  readonly mirrored: boolean;
  readonly spacing?: number;
  readonly zoom?: number;
  /** Width docked developer tools take from the page. */
  readonly developerTools?: number;
}) {
  const width = 1200;
  const state = { x: 16, zoom: input.zoom ?? 1, fullScreen: false };
  const closeToZoom = (input.mirrored ? -2 : 2) * (input.spacing ?? 23);
  const listeners = new Set<() => void>();
  const overlay = {
    get visible() {
      return !state.fullScreen;
    },
    getTitlebarAreaRect: () => {
      const reserved = 2 * state.x + 14 + closeToZoom;
      return {
        x: Math.floor(reserved / state.zoom),
        width: Math.ceil((width - reserved) / state.zoom),
      };
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  const page = {
    outerWidth: width,
    get innerWidth() {
      return (width - (input.developerTools ?? 0)) / state.zoom;
    },
  };
  return {
    state,
    setFullScreen: (fullScreen: boolean) => {
      state.fullScreen = fullScreen;
      for (const listener of listeners) listener();
    },
    /** Left edges of the buttons, from left to right. */
    buttons: () =>
      [state.x, state.x + closeToZoom / 2, state.x + closeToZoom].toSorted((a, b) => a - b),
    window: {
      isDestroyed: () => false,
      webContents: {
        getZoomFactor: () => state.zoom,
        mainFrame: {
          executeJavaScript: (script: string) =>
            NodeVM.runInNewContext(script, {
              navigator: { windowControlsOverlay: overlay },
              window: page,
              setTimeout,
              clearTimeout,
            }) as Promise<unknown>,
        },
      },
    } as unknown as Electron.BrowserWindow,
  };
}

describe("macOS window buttons", () => {
  let buttons: typeof import("./scientMacosWindowButtons.ts");
  beforeEach(async () => {
    vi.resetModules();
    buttons = await import("./scientMacosWindowButtons.ts");
  });
  afterEach(() => void vi.useRealTimers());

  // macOS 26 spaces the buttons 23 points apart, earlier releases 20.
  it.each([
    { spacing: 23, zoom: 1 },
    { spacing: 20, zoom: 1 },
    { spacing: 20, zoom: 1.2 },
  ])("moves mirrored buttons back into the window ($spacing apart, zoom $zoom)", async (shape) => {
    const fake = makeWindow({ ...shape, mirrored: true });
    expect(fake.buttons()[0]).toBeLessThan(0);

    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(true);
    // Within the point that whole CSS pixels can lose.
    fake.state.x = buttons.macosCloseButtonX();
    expect(Math.abs(fake.buttons()[0]! - 16)).toBeLessThanOrEqual(1);
    // The next window starts there, and measuring it does not move the buttons again.
    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(false);
    expect(buttons.macosCloseButtonX()).toBe(fake.state.x);
  });

  it.each([
    { name: "at 100%", zoom: 1 },
    { name: "at 500%", zoom: 5 },
    { name: "at 25%", zoom: 0.25 },
    { name: "beside docked developer tools", zoom: 1, developerTools: 500 },
  ])("leaves left-to-right buttons alone $name", async (shape) => {
    const fake = makeWindow({ ...shape, mirrored: false });
    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(false);
    expect(buttons.macosCloseButtonX()).toBe(16);
  });

  it("leaves left-to-right buttons alone when the zoom changes before the answer arrives", async () => {
    const fake = makeWindow({ mirrored: false, zoom: 5 });
    const measured = buttons.detectMirroredMacosWindowButtons(fake.window);
    fake.state.zoom = 1;
    expect(await measured).toBe(false);
    expect(buttons.macosCloseButtonX()).toBe(16);
  });

  it("measures a window that loaded in full screen once it has left it", async () => {
    vi.useFakeTimers();
    const fake = makeWindow({ mirrored: true });
    fake.setFullScreen(true);
    const measured = buttons.detectMirroredMacosWindowButtons(fake.window);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(buttons.macosCloseButtonX()).toBe(16);

    fake.setFullScreen(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(await measured).toBe(true);
    expect(buttons.macosCloseButtonX()).toBe(62);
  });
});

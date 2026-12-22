import type * as Electron from "electron";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

/** Reserves room as Electron does: from the close button's position and the zoom button's. */
function makeWindow(input: {
  readonly mirrored: boolean;
  readonly spacing: number;
  readonly zoom?: number;
  readonly fullScreen?: boolean;
}) {
  const zoom = input.zoom ?? 1;
  let x = 16;
  const closeToZoom = (input.mirrored ? -2 : 2) * input.spacing;
  return {
    place: (next: number) => {
      x = next;
    },
    /** Left edges of close, minimize and zoom. */
    buttons: () => [x, x + closeToZoom / 2, x + closeToZoom],
    window: {
      isDestroyed: () => false,
      webContents: {
        getZoomFactor: () => zoom,
        executeJavaScript: () =>
          Promise.resolve(input.fullScreen ? null : (2 * x + 14 + closeToZoom) / zoom),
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

  // macOS 26 spaces the buttons 23 points apart, earlier releases 20.
  it.each([
    { spacing: 23, zoom: 1 },
    { spacing: 20, zoom: 1 },
    { spacing: 23, zoom: 1.2 },
  ])("moves mirrored buttons back into the window ($spacing apart, zoom $zoom)", async (shape) => {
    const fake = makeWindow({ ...shape, mirrored: true });
    expect(Math.min(...fake.buttons())).toBeLessThan(0);

    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(true);
    fake.place(buttons.macosCloseButtonX());

    const spots = [16, 16 + shape.spacing, 16 + 2 * shape.spacing];
    expect(fake.buttons().toSorted((left, right) => left - right)).toEqual(spots);
    // The next window starts there, and measuring it does not move the buttons again.
    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(false);
    expect(buttons.macosCloseButtonX()).toBe(spots[2]);
  });

  it.each([
    { name: "left to right", mirrored: false },
    { name: "hidden in full screen", mirrored: true, fullScreen: true },
  ])("leaves buttons that are $name alone", async (shape) => {
    const fake = makeWindow({ ...shape, spacing: 23 });
    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(false);
    expect(buttons.macosCloseButtonX()).toBe(16);
  });
});

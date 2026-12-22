import type * as Electron from "electron";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

/** Reserves room as Electron does: from the close button's position and the zoom button's. */
function makeWindow(input: {
  readonly mirrored: boolean;
  readonly spacing: number;
  readonly zoom?: number;
  readonly reserved?: number | null;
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
        // The page reads whole CSS pixels.
        executeJavaScript: () =>
          Promise.resolve(
            input.reserved === undefined
              ? Math.floor((2 * x + 14 + closeToZoom) / zoom)
              : input.reserved,
          ),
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
    { spacing: 20, zoom: 1.2 },
  ])("moves mirrored buttons back into the window ($spacing apart, zoom $zoom)", async (shape) => {
    const fake = makeWindow({ ...shape, mirrored: true });
    expect(Math.min(...fake.buttons())).toBeLessThan(0);

    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(true);
    fake.place(buttons.macosCloseButtonX());

    // Within the point that whole CSS pixels can lose.
    const closeButtonX = buttons.macosCloseButtonX();
    expect(Math.abs(closeButtonX - (16 + 2 * shape.spacing))).toBeLessThanOrEqual(1);
    expect(Math.abs(Math.min(...fake.buttons()) - 16)).toBeLessThanOrEqual(1);
    // The next window starts there, and measuring it does not move the buttons again.
    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(false);
    expect(buttons.macosCloseButtonX()).toBe(closeButtonX);
  });

  it.each([
    { name: "left to right", mirrored: false },
    { name: "hidden in full screen", mirrored: true, reserved: null },
    { name: "measured beside docked developer tools", mirrored: true, reserved: -400 },
  ])("leaves buttons that are $name alone", async (shape) => {
    const fake = makeWindow({ ...shape, spacing: 23 });
    expect(await buttons.detectMirroredMacosWindowButtons(fake.window)).toBe(false);
    expect(buttons.macosCloseButtonX()).toBe(16);
  });
});

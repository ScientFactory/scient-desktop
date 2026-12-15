import { expect, it } from "vite-plus/test";
import type { BrowserWindow } from "electron";
import { locateDrop, receivesReveal, setWindowThread } from "./targets.ts";
function app(id: number, left: number, zoom = 1, minimized = false) {
  return {
    id,
    isVisible: () => true,
    isMinimized: () => minimized,
    getBounds: () => ({ x: left, y: 0, width: 800, height: 600 }),
    getContentBounds: () => ({ x: left + 8, y: 30, width: 784, height: 560 }),
    webContents: { getZoomFactor: () => zoom },
  } as unknown as BrowserWindow;
}
it("delivers once to the thread even after window focus changes and falls back to the last used window", () => {
  const a = app(1, 0),
    b = app(2, 800);
  setWindowThread(a, "thread-a");
  setWindowThread(b, "thread-b");
  expect(receivesReveal([b, a], b, "thread-a", "r1")).toBe(false);
  expect(receivesReveal([a, b], a, "thread-a", "r1")).toBe(true);
  expect(receivesReveal([a, b], a, "thread-c", "r2")).toBe(true);
  expect(receivesReveal([b, a], b, "thread-c", "r2")).toBe(false);
});
it("maps the release between zoom levels and picks only the front eligible window", () => {
  const a = app(1, 0, 1.5),
    b = app(2, 800, 2),
    c = app(3, 800),
    d = app(4, 800, 1, true);
  expect(locateDrop([a, d, b, c], a, { x: 600, y: 20 })).toEqual({
    screen: { x: 908, y: 60 },
    target: { id: 2, x: 50, y: 15 },
  });
  expect(locateDrop([a, b], a, { x: 100, y: 200 }).target).toBeNull();
});

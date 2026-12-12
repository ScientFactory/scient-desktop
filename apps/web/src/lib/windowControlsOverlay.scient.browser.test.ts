// The caption strip's height that page layouts subtract: Windows and Linux draw one over the page,
// macOS keeps its own topbar even though its overlay reports where the buttons stand.
import { expect, it, vi } from "vite-plus/test";

import { windowControlsOverlayHeight } from "./windowControlsOverlay";

vi.mock("~/env", () => ({ isElectron: true }));

/** Stands in for Electron's window on one platform, with a visible overlay, for one test. */
function stubWindow(platform: string): Disposable {
  Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
  Object.defineProperty(navigator, "windowControlsOverlay", {
    value: {
      visible: true,
      getTitlebarAreaRect: () => new DOMRect(92, 0, window.innerWidth - 92, 52),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    configurable: true,
  });
  return {
    [Symbol.dispose]: () => {
      Reflect.deleteProperty(navigator, "platform");
      Reflect.deleteProperty(navigator, "windowControlsOverlay");
    },
  };
}

it.each([
  ["MacIntel", 0],
  ["Win32", 52],
] as const)(
  "subtracts the caption strip only where it covers the page (%s)",
  (platform, height) => {
    using _window = stubWindow(platform);
    expect(windowControlsOverlayHeight()).toBe(height);
  },
);

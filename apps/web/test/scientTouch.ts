import { vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

const hovers = () => matchMedia("(hover: hover)").matches;

/**
 * Shows the page as a touch screen until disposed. Turning the emulation off gives the page the
 * machine's own pointer, and a Linux runner has none, so hover styles stayed off in every later
 * file on that page. This screenshot makes Chromium apply Playwright's mouse settings again.
 */
export async function emulateTouch() {
  const hovered = hovers();
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  return {
    [Symbol.asyncDispose]: async () => {
      await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await cdp().send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 1,
        captureBeyondViewport: true,
      });
      await vi.waitFor(() => {
        if (hovers() !== hovered) throw new Error("Touch emulation left hover styles changed.");
      });
    },
  };
}

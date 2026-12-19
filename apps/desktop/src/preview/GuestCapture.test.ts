import { describe, expect, it, vi } from "vite-plus/test";

import { captureGuestScreenshot } from "./GuestCapture.ts";

const image = (width: number, height: number, empty = false) => {
  const self = {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    resize: vi.fn((size: { width: number; height: number }) => image(size.width, size.height)),
    toPNG: () => Buffer.from(`png ${width}x${height}`),
    toJPEG: vi.fn((quality: number) => Buffer.from(`jpeg ${width}x${height} q${quality}`)),
  };
  return self;
};

const guest = (shot = image(2400, 1800)) => {
  const capturePage = vi.fn(async (_rect?: Electron.Rectangle) => shot);
  // As Chromium reports a page at 150% on a 2x display: `zoom` is the layout zoom (page
  // zoom times device scale), `scale` the pinch zoom.
  const sendCommand = vi.fn(async (method: string) =>
    method === "Page.getLayoutMetrics"
      ? {
          cssVisualViewport: {
            pageX: 0,
            pageY: 300,
            clientWidth: 800,
            clientHeight: 600,
            zoom: 3,
            scale: 1,
          },
        }
      : {},
  );
  return {
    webContents: { capturePage, getZoomFactor: () => 1.5 } as unknown as Electron.WebContents,
    debuggee: { sendCommand } as unknown as Electron.Debugger,
    capturePage,
    shot,
  };
};

const decode = (result: { readonly data: string } | null) =>
  result && Buffer.from(result.data, "base64").toString();

describe("captureGuestScreenshot", () => {
  it("captures the viewport as CDP does when no clip is given", async () => {
    const { webContents, debuggee, capturePage } = guest();
    expect(decode(await captureGuestScreenshot(webContents, debuggee, {}))).toBe("png 2400x1800");
    expect(capturePage).toHaveBeenCalledWith();
  });

  it("captures a clip in page coordinates at the page's zoom, scale and JPEG quality", async () => {
    const { webContents, debuggee, capturePage } = guest(image(300, 150));
    const result = await captureGuestScreenshot(webContents, debuggee, {
      format: "jpeg",
      quality: 40,
      // Playwright adds the scroll offset: this is 20 CSS px below the viewport's top.
      clip: { x: 10, y: 320, width: 100, height: 50, scale: 0.5 },
    });
    expect(capturePage).toHaveBeenCalledWith({ x: 15, y: 30, width: 150, height: 75 });
    expect(decode(result)).toBe("jpeg 150x75 q40");
  });

  it("leaves to CDP what Electron's capture cannot answer", async () => {
    const { webContents, debuggee, capturePage } = guest();
    // Past the viewport: CDP can capture beyond it, Electron cannot.
    expect(
      await captureGuestScreenshot(webContents, debuggee, {
        clip: { x: 0, y: 800, width: 100, height: 200, scale: 1 },
        captureBeyondViewport: true,
      }),
    ).toBeNull();
    expect(await captureGuestScreenshot(webContents, debuggee, { format: "webp" })).toBeNull();
    expect(capturePage).not.toHaveBeenCalled();
    // A guest with no frame yet is not CDP's to answer: it would wait on the same missing frame.
    const blank = guest(image(0, 0, true));
    await expect(captureGuestScreenshot(blank.webContents, blank.debuggee, {})).rejects.toThrow(
      "no frame",
    );
  });
});

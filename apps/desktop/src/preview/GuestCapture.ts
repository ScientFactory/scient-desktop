/** Screenshots of a guest nobody looks at, from Electron's own capture instead of CDP frames. */

/** Chromium's quality for a JPEG screenshot that names none. */
const DEFAULT_JPEG_QUALITY = 80;

interface Clip {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale?: number;
}

interface LayoutMetrics {
  readonly cssVisualViewport: {
    readonly pageX: number;
    readonly pageY: number;
    readonly clientWidth: number;
    readonly clientHeight: number;
    /** Pinch zoom. CDP's `zoom` is the layout zoom, browser zoom times device scale. */
    readonly scale?: number;
  };
}

const isClip = (value: unknown): value is Clip => {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  return [x, y, width, height].every((part) => typeof part === "number" && Number.isFinite(part));
};

/**
 * Answers `Page.captureScreenshot` like CDP: base64 PNG or JPEG of the viewport, or of a clip in
 * page coordinates at its scale. A guest the window does not show paints too slowly for CDP's
 * capture, which waits on its next frame; Electron's capture draws one at once. Null leaves the
 * request to CDP: a format Electron cannot encode, a clip past the viewport, or no frame.
 */
export const captureGuestScreenshot = async (
  webContents: Electron.WebContents,
  debuggee: Electron.Debugger,
  params: Record<string, unknown>,
): Promise<{ readonly data: string } | null> => {
  const format = params["format"] ?? "png";
  if (format !== "png" && format !== "jpeg") return null;
  const clip = params["clip"];
  let rect: Electron.Rectangle | undefined;
  let scale = 1;
  if (clip !== undefined) {
    if (!isClip(clip) || clip.width <= 0 || clip.height <= 0) return null;
    const { cssVisualViewport: view } = (await debuggee.sendCommand(
      "Page.getLayoutMetrics",
    )) as LayoutMetrics;
    // CDP clips in page coordinates; Electron captures the view, in DIPs.
    const x = clip.x - view.pageX;
    const y = clip.y - view.pageY;
    const edge = 0.5;
    if (
      x < -edge ||
      y < -edge ||
      x + clip.width > view.clientWidth + edge ||
      y + clip.height > view.clientHeight + edge
    )
      return null;
    const dip = webContents.getZoomFactor() * (view.scale ?? 1);
    rect = {
      x: Math.max(0, Math.round(x * dip)),
      y: Math.max(0, Math.round(y * dip)),
      width: Math.max(1, Math.round(clip.width * dip)),
      height: Math.max(1, Math.round(clip.height * dip)),
    };
    scale = typeof clip.scale === "number" && clip.scale > 0 ? clip.scale : 1;
  }
  let image = await (rect ? webContents.capturePage(rect) : webContents.capturePage());
  if (image.isEmpty()) return null;
  if (scale !== 1) {
    const size = image.getSize();
    image = image.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: "best",
    });
  }
  const quality = params["quality"];
  const encoded =
    format === "png"
      ? image.toPNG()
      : image.toJPEG(
          typeof quality === "number"
            ? Math.min(100, Math.max(0, Math.round(quality)))
            : DEFAULT_JPEG_QUALITY,
        );
  return { data: encoded.toString("base64") };
};

// SCIENT-OWNED: macOS can lay the window buttons out right to left while the app runs in English.
// Electron follows the app's language, so it puts two of them outside the window and tells the page
// they take no room. No API reports their order, but the room Electron reserves shows it.
import type * as Electron from "electron";

const LEFT_MARGIN = 16;
const BUTTON_WIDTH = 14;

// The layout direction belongs to the process, so the first window that measures it answers for all.
let closeButtonX = LEFT_MARGIN;

/** Left edge of the close button: the first of the three, or the last when macOS mirrors them. */
export const macosCloseButtonX = (): number => closeButtonX;

/**
 * Where the close button belongs, from the room Electron reserved with it at `x`; undefined when
 * the buttons already run left to right. Electron reserves both margins plus the distance from the
 * close button's left edge to the zoom button's right edge, which is negative when mirrored.
 */
export function mirroredCloseButtonX(x: number, reservedWidth: number): number | undefined {
  const spacing = (2 * x + BUTTON_WIDTH - reservedWidth) / 2;
  // macOS has used 20 and 23 points. Anything far off is not a row of buttons: docked developer
  // tools, for one, make the page narrower than the window it is compared with.
  return spacing >= BUTTON_WIDTH && spacing <= 32 ? LEFT_MARGIN + 2 * spacing : undefined;
}

const RESERVED_WIDTH_SCRIPT = `(() => {
  const overlay = navigator.windowControlsOverlay;
  if (!overlay?.visible) return null;
  const free = overlay.getTitlebarAreaRect();
  return free.x > 0 ? free.x : window.innerWidth - free.width;
})()`;

/** Measures a loaded window; true when the buttons turned out mirrored and must be placed again. */
export async function detectMirroredMacosWindowButtons(
  window: Electron.BrowserWindow,
): Promise<boolean> {
  if (closeButtonX !== LEFT_MARGIN) return false;
  const reserved: unknown = await window.webContents.executeJavaScript(RESERVED_WIDTH_SCRIPT);
  // Null in full screen, where macOS hides the buttons.
  if (typeof reserved !== "number" || window.isDestroyed()) return false;
  const mirroredX = mirroredCloseButtonX(
    LEFT_MARGIN,
    Math.round(reserved * window.webContents.getZoomFactor()),
  );
  if (mirroredX === undefined) return false;
  closeButtonX = mirroredX;
  return true;
}

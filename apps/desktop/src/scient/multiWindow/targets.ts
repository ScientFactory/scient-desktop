import type { BrowserWindow } from "electron";

type Point = { x: number; y: number };
const threads = new WeakMap<BrowserWindow, string | null>();
const recipients = new Map<string, number>();

export function setWindowThread(window: BrowserWindow, key: string | null) {
  threads.set(window, key);
}

// ElectronWindow maintains most-recent focus order even while another application
// is foreground. Keep the election stable across delivery to different renderers.
export function receivesReveal(
  windows: readonly BrowserWindow[],
  sender: BrowserWindow,
  key: string,
  request: string,
) {
  const identity = JSON.stringify([key, request]);
  const chosen = recipients.get(identity);
  const target =
    windows.find((w) => w.id === chosen) ??
    windows.find((w) => threads.get(w) === key) ??
    windows[0];
  if (!target) return false;
  recipients.set(identity, target.id);
  if (recipients.size > 256) recipients.delete(recipients.keys().next().value!);
  return target === sender;
}

// Source pointer positions are renderer CSS pixels. Convert through device-independent
// screen coordinates, accounting separately for each content origin and zoom.
export function locateDrop(windows: readonly BrowserWindow[], sender: BrowserWindow, point: Point) {
  const source = sender.getContentBounds();
  const factor = sender.webContents.getZoomFactor();
  const screen = {
    x: Math.round(source.x + point.x * factor),
    y: Math.round(source.y + point.y * factor),
  };
  const target = windows.find((w) => {
    if (!w.isVisible() || w.isMinimized()) return false;
    const bounds = w.getBounds();
    return (
      screen.x >= bounds.x &&
      screen.x < bounds.x + bounds.width &&
      screen.y >= bounds.y &&
      screen.y < bounds.y + bounds.height
    );
  });
  if (!target || target === sender) return { screen, target: null };
  const rect = target.getContentBounds();
  const scale = target.webContents.getZoomFactor();
  return {
    screen,
    target: { id: target.id, x: (screen.x - rect.x) / scale, y: (screen.y - rect.y) / scale },
  };
}

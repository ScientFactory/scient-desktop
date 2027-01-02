import type * as Electron from "electron";

const holds = new WeakMap<Electron.WebContents, Set<string>>();

/**
 * A browser tab's guest has one throttling switch. Each need holds it off by name, and
 * throttling returns when the last hold ends. An app window's page has its own
 * (window/backgroundThrottling.ts).
 */
export function holdGuestUnthrottled(
  guest: Electron.WebContents,
  reason: "first-page" | "frame-capture",
  held: boolean,
): void {
  const reasons = holds.get(guest) ?? new Set<string>();
  holds.set(guest, reasons);
  if (held) reasons.add(reason);
  else reasons.delete(reason);
  guest.setBackgroundThrottling(reasons.size === 0);
}

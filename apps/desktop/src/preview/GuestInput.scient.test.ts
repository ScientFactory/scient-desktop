import * as NodeVM from "node:vm";
import { it, expect, vi } from "vite-plus/test";
import { previewOwners } from "../scient/multiWindow/previewHostWindows.ts";
import { sendPageCommand } from "./GuestInput.ts";

it.each(["guest", "other", "moved", "background", "switched", "no-frame"])(
  "restores native focus only for a press that focused its own guest (%s)",
  async (outcome) => {
    const composer = { tagName: "TEXTAREA", isConnected: true };
    const doc = { activeElement: composer };
    let focus = "app";
    let foreground = outcome !== "background";
    const host = {
      focus: vi.fn(() => {
        focus = "app";
      }),
      isFocused: () => focus === "app",
      isDestroyed: () => false,
      executeJavaScript: async (script: string) =>
        NodeVM.runInNewContext(script, { document: doc }),
    };
    const container = { isFocused: () => false, isDestroyed: () => false } as Electron.WebContents;
    previewOwners.set(container, {
      webContents: host,
      isDestroyed: () => false,
      isFocused: () => foreground,
    } as unknown as Electron.BrowserWindow);
    const guest = {
      id: 50,
      hostWebContents: container,
      isFocused: () => focus === "guest",
      isDestroyed: () => false,
      focusedFrame: outcome === "no-frame" ? null : {},
    } as unknown as Electron.WebContents;
    const debuggee = {
      sendCommand: async () => {
        focus = outcome === "other" ? "other" : "guest";
        if (outcome === "background") foreground = true;
        if (outcome === "switched") foreground = false;
        if (outcome === "moved") previewOwners.delete(container);
        return {};
      },
    } as unknown as Electron.Debugger;
    await sendPageCommand(guest, debuggee, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      x: 5,
      y: 5,
    });
    expect(host.focus).toHaveBeenCalledTimes(outcome === "guest" ? 1 : 0);
    expect(doc.activeElement).toBe(composer);
  },
);

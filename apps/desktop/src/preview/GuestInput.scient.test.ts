import * as NodeVM from "node:vm";
import { it, expect, vi } from "vite-plus/test";
import { previewOwners } from "../scient/multiWindow/previewHostWindows.ts";
import { sendPageCommand } from "./GuestInput.ts";

it.each(["guest", "other", "moved"])(
  "restores native focus only for a press that focused its own guest (%s)",
  async (outcome) => {
    const composer = { tagName: "TEXTAREA", isConnected: true };
    const doc = { activeElement: composer };
    let focus = "app";
    const host = {
      focus: vi.fn(() => {
        focus = "app";
      }),
      isFocused: () => focus === "app",
      isDestroyed: () => false,
      executeJavaScript: async (script: string) =>
        NodeVM.runInNewContext(script, { document: doc }),
    };
    const container = { isFocused: () => false } as Electron.WebContents;
    previewOwners.set(container, host as unknown as Electron.WebContents);
    const guest = {
      id: 50,
      hostWebContents: container,
      isFocused: () => focus === "guest",
      isDestroyed: () => false,
      focusedFrame: null,
    } as unknown as Electron.WebContents;
    const debuggee = {
      sendCommand: async () => {
        focus = outcome === "other" ? "other" : "guest";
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

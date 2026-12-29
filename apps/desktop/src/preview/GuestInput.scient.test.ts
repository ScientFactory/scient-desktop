import * as NodeVM from "node:vm";
import { it, expect, vi } from "vite-plus/test";
import {
  consumeAgentFocusReturn,
  previewOwners,
} from "../scient/multiWindow/previewHostWindows.ts";
import { sendPageCommand } from "./GuestInput.ts";

it.each([
  "guest",
  "other",
  "moved",
  "background",
  "inactive",
  "already-focused",
  "switched",
  "no-frame",
])("restores native focus only for a press that focused its own guest (%s)", async (outcome) => {
  const composer = { tagName: "TEXTAREA", isConnected: true };
  const doc = { activeElement: composer };
  let focus = outcome === "already-focused" ? "guest" : "app";
  let foreground = !["background", "inactive", "already-focused"].includes(outcome);
  const context = NodeVM.createContext({
    document: doc,
    window: new EventTarget(),
    setTimeout,
    clearTimeout,
  });
  const host = {
    focus: vi.fn(() => {
      focus = "app";
    }),
    isFocused: () => focus === "app",
    isDestroyed: () => false,
    executeJavaScript: async (script: string) => NodeVM.runInContext(script, context),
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
    get focusedFrame() {
      return focus === "guest" && outcome !== "no-frame" ? {} : null;
    },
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
  expect(consumeAgentFocusReturn(guest, host as unknown as Electron.WebContents)).toBe(
    outcome === "inactive" || outcome === "switched",
  );
  expect(doc.activeElement).toBe(composer);
});

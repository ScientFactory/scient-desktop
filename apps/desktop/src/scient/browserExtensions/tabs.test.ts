import * as NodeEvents from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { expect, it } from "vite-plus/test";

import {
  activePreviewTab,
  choosePreviewTab,
  focusPreviewWindow,
  forgetPreviewTab,
  lastPreviewWindow,
  pressPreviewTab,
  showPreviewTab,
  usePreviewTab,
} from "../multiWindow/previewTabs.ts";
import { matchesWindowQuery } from "./tabQuery.ts";

const window = (focused: () => unknown) => {
  const self: object = { isDestroyed: () => false, isFocused: () => focused() === self };
  return self as BrowserWindow;
};
const page = () =>
  Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
  }) as unknown as WebContents;

it("names the tab the person used last, across windows, background tabs and a move", () => {
  let focused: unknown;
  const left = window(() => focused);
  const right = window(() => focused);
  const use = (target: BrowserWindow) => {
    focused = target;
    focusPreviewWindow(target);
  };
  const current = () => activePreviewTab(lastPreviewWindow())?.tabId;
  for (const [tabId, at] of [
    ["a", left],
    ["b", right],
    ["agent", right],
  ] as const)
    showPreviewTab({ tabId, guest: page(), window: at });
  choosePreviewTab("a", true);
  choosePreviewTab("b", true);
  use(right);
  expect(current()).toBe("b");
  // An agent's input in a tab nobody is looking at changes nothing.
  usePreviewTab("agent");
  usePreviewTab("a");
  expect(current()).toBe("b");
  use(left);
  expect(current()).toBe("a");

  const guest = activePreviewTab(right)!.guest;
  showPreviewTab({ tabId: "b", guest, window: left });
  usePreviewTab("b");
  expect(current()).toBe("b");
  expect(activePreviewTab(right)).toBeUndefined();
  forgetPreviewTab("b");
  expect(current()).toBe("a");

  // A press in a window that the system hasn't focused yet still names that window's tab.
  showPreviewTab({ tabId: "c", guest: page(), window: right });
  pressPreviewTab("c");
  expect(current()).toBe("c");
  forgetPreviewTab("c");
  forgetPreviewTab("a");
  forgetPreviewTab("agent");
});

it("answers a query's window questions as Chrome does", () => {
  const last = { active: true, lastFocusedWindow: true };
  expect(matchesWindowQuery(query(last), 1, 1, "normal")).toBe(true);
  expect(matchesWindowQuery(query(last), 2, 1, "normal")).toBe(false);
  expect(matchesWindowQuery(query({ windowId: -2 }), 1, 1, "normal")).toBe(true);
  expect(matchesWindowQuery(query({ currentWindow: false }), 2, 1, "normal")).toBe(true);
  expect(matchesWindowQuery(query({ windowType: "normal" }), 2, 1, "popup")).toBe(false);
});
const query = (part: object) => ({
  windowId: undefined,
  currentWindow: undefined,
  lastFocusedWindow: undefined,
  windowType: undefined,
  ...part,
});

import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { sectionMenuItem } from "../scient/sections/menu";
import { buildSidebarThreadMenuItems, type SidebarThreadMenuState } from "./threadActionMenu.logic";

const state: SidebarThreadMenuState = {
  canOperate: true,
  branch: "main",
  isPinned: false,
  isSettled: false,
  confirmsDelete: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [],
  grouped: false,
  canShareWithGuest: true,
  canContinueElsewhere: true,
  canMoveWorkspace: true,
  sectionMenu: sectionMenuItem(1, mSource),
  keepAwakeChosen: false,
  openInNewWindow: { id: "open-in-new-window", label: "Open in new window", icon: "app-window" },
  browserProfileMenu: {
    id: "browser-profile",
    label: "Browser profile",
    icon: "globe",
    children: [{ id: "browser-profile:inherit", label: "Default (Main)", checked: true }],
  },
};

describe("buildSidebarThreadMenuItems", () => {
  it("shows no icons, so every label starts at one edge", () => {
    const items = buildSidebarThreadMenuItems(state);
    expect(items.map((item) => item.id)).toEqual(
      expect.arrayContaining(["section", "keep-awake", "open-in-new-window", "browser-profile"]),
    );
    expect(items.filter((item) => item.icon !== undefined).map((item) => item.id)).toEqual([]);
  });
});

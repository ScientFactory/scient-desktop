import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { sectionMenuItem } from "../scient/sections/menu";
import { buildSidebarThreadMenuItems, type ThreadActionMenuState } from "./threadActionMenu.logic";

const state: ThreadActionMenuState = {
  canOperate: true,
  branch: "main",
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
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
};

describe("buildSidebarThreadMenuItems", () => {
  it("shows no icons, so Move to section lines up with the other labels", () => {
    const items = buildSidebarThreadMenuItems(state);
    expect(items.some((item) => item.id === "section")).toBe(true);
    expect(items.filter((item) => item.icon !== undefined).map((item) => item.id)).toEqual([]);
  });
});

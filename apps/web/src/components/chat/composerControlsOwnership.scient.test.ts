import { describe, expect, it } from "vite-plus/test";

import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

const base = {
  matchesDefault: true,
  shownInStrip: false,
  collapsed: false,
  measuredHiddenBlockCount: 0,
};

// regression: cf303d5bb31 give Permissions their own card
describe("resolveComposerControlsOwnership with Scient's Permissions card", () => {
  it("keeps a permissions icon at the default, and that chip owns composer.mode", () => {
    expect(resolveComposerControlsOwnership(base)).toMatchObject({
      accessDisplay: "icon",
      showModeBlock: true,
      hiddenBlockIds: [],
      pickerOwnsModeShortcut: false,
    });
  });

  it("leaves Permissions and composer.mode to the new-thread strip button", () => {
    expect(resolveComposerControlsOwnership({ ...base, shownInStrip: true })).toMatchObject({
      accessDisplay: "hidden",
      showModeBlock: false,
      hiddenBlockIds: [],
      pickerOwnsModeShortcut: false,
    });
  });
});

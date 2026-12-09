import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { getChangedScientSettingLabels } from "./settingsRestore";

describe("Scient's part of Restore defaults", () => {
  it("lists the conversation text direction only when it changed", () => {
    expect(getChangedScientSettingLabels(DEFAULT_UNIFIED_SETTINGS)).toEqual([]);
    expect(getChangedScientSettingLabels({ contentDirection: "rtl" })).toEqual([
      "Conversation text direction",
    ]);
  });
});

import { getBackgroundActivityPresetSettings } from "@t3tools/shared/backgroundActivitySettings";
import { describe, expect, it } from "vite-plus/test";

import { BACKGROUND_ACTIVITY_BOOLEAN_OVERRIDES } from "./BackgroundActivitySettings";

// No client sends `lowPowerMode`, and the desktop app reports the host's as "unknown". Give a
// key its switch back when something reports its signal.
const UNREPORTED_PAUSE_SETTINGS = ["pauseWhenClientLowPower", "pauseWhenHostLowPower"];

describe("background activity power switches (Scient)", () => {
  it("offers a switch only for a pause setting whose signal a host or client reports", () => {
    const shown = BACKGROUND_ACTIVITY_BOOLEAN_OVERRIDES.map(({ key }) => key);
    expect(shown).toEqual(["pauseWhenHostLocked", "pauseWhenOnBattery"]);
    const pauseSettings = Object.keys(getBackgroundActivityPresetSettings("balanced")).filter(
      (key) => key.startsWith("pauseWhen"),
    );
    expect([...shown, ...UNREPORTED_PAUSE_SETTINGS].toSorted()).toEqual(pauseSettings.toSorted());
  });
});

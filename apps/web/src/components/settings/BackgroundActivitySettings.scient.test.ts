import { getBackgroundActivityPresetSettings } from "@t3tools/shared/backgroundActivitySettings";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  BACKGROUND_ACTIVITY_BOOLEAN_OVERRIDES,
  BACKGROUND_ACTIVITY_PROFILE_DESCRIPTIONS,
} from "./BackgroundActivitySettings";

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

  it("promises no pause for low power mode or for a client on battery", () => {
    const copy = [
      ...Object.values(BACKGROUND_ACTIVITY_PROFILE_DESCRIPTIONS),
      ...BACKGROUND_ACTIVITY_BOOLEAN_OVERRIDES.map(({ label }) => label),
    ].map((message) => mSource(message));
    for (const text of copy) {
      expect(text).not.toMatch(/low power/i);
      expect(text).not.toMatch(/client[^.]*battery/i);
    }
    expect(copy.filter((text) => /battery/i.test(text))).toEqual([
      "Also pauses background probes when the host is on battery.",
      "Pause when host is on battery",
    ]);
  });
});

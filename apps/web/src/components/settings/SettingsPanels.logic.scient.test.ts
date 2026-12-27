import {
  DEFAULT_UNIFIED_SETTINGS,
  type BackgroundActivitySettings,
} from "@t3tools/contracts/settings";
import {
  normalizeBackgroundActivitySettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import { backgroundActivityOverrideSettings } from "@t3tools/client-runtime/provider-advanced";
import { describe, expect, it } from "vite-plus/test";

import {
  backgroundActivitySharedPolicySettings,
  getChangedBrowserSettingLabels,
  getChangedTypographySettingLabels,
  resolveBackgroundActivityProfileOption,
} from "./SettingsPanels.logic";

describe("typography settings restore", () => {
  it("detects family and size changes by font row", () => {
    expect(getChangedTypographySettingLabels(DEFAULT_UNIFIED_SETTINGS)).toEqual([]);
    expect(
      getChangedTypographySettingLabels({
        ...DEFAULT_UNIFIED_SETTINGS,
        fontSizeInterface: 19,
        fontFamilyCode: "Fira Code",
      }),
    ).toEqual(["Interface font", "Code font"]);
  });
});

describe("getChangedBrowserSettingLabels", () => {
  // regression: 949feb61e4 feat(web): configurable browser defaults in Settings → Integrations (#7082)
  // Sole guard: these labels also decide whether Restore defaults is offered for each browser default.
  it("labels each browser default that differs", () => {
    expect(
      getChangedBrowserSettingLabels({
        ...DEFAULT_UNIFIED_SETTINGS,
        browserDefaultViewport: { _tag: "freeform", width: 900, height: 600 },
        browserDefaultZoomFactor: 1.5,
        browserDefaultAppearance: "dark",
        browserRecordingFrameRate: 60,
        browserRecordingShowKeyPresses: true,
        browserRecordingShowMousePresses: true,
        browserLinkTarget: "system",
        browserAutoShowFloatingPreview: !DEFAULT_UNIFIED_SETTINGS.browserAutoShowFloatingPreview,
        pullRequestLinksOpenInApp: false,
      }),
    ).toEqual([
      "Browser viewport",
      "Browser zoom",
      "Browser appearance",
      "Recording frame rate",
      "Recording key presses",
      "Recording mouse presses",
      "Open links in",
      "Floating preview",
      "Open pull requests in Scient",
    ]);
  });
});

describe("background activity low-power choices", () => {
  // The dialog no longer shows the low-power switches; a choice stored before stays in force.
  const backgroundActivity: BackgroundActivitySettings = {
    schemaVersion: 1,
    profile: "custom",
    baseProfile: "balanced",
    overrides: { pauseWhenHostLowPower: false, pauseWhenClientLowPower: false },
  };
  const settings = { ...DEFAULT_UNIFIED_SETTINGS, backgroundActivity };

  it("keeps them when a shown switch changes", () => {
    const update = backgroundActivityOverrideSettings(
      backgroundActivity,
      resolveServerBackgroundActivitySettings(settings),
      { pauseWhenOnBattery: true },
    );
    expect(normalizeBackgroundActivitySettings(update.backgroundActivity)).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: {
        pauseWhenHostLowPower: false,
        pauseWhenClientLowPower: false,
        pauseWhenOnBattery: true,
      },
    });
  });

  it("keeps them across a shared policy change", () => {
    expect(resolveBackgroundActivityProfileOption(settings)).toBe("advanced");
    const next = backgroundActivitySharedPolicySettings(settings, "battery-saver");
    expect(next.overrides).toEqual({
      pauseWhenHostLowPower: false,
      pauseWhenClientLowPower: false,
    });
    expect(
      resolveServerBackgroundActivitySettings({ ...settings, backgroundActivity: next }),
    ).toMatchObject({
      profile: "battery-saver",
      pauseWhenOnBattery: true,
      pauseWhenHostLowPower: false,
      pauseWhenClientLowPower: false,
    });
  });
});

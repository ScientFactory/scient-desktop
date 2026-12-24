import { describe, expect, it } from "vite-plus/test";
import { getVisibleSettingsSectionIds } from "./settingsSectionVisibility";

describe("settings section visibility", () => {
  it("shows results only on the settled page they were observed on", () => {
    const generalVisibility = {
      path: "/settings/general",
      targetIds: new Set(["text-generation"]),
    };

    expect(
      getVisibleSettingsSectionIds({
        activePath: "/settings/general",
        observedPath: "/settings/general",
        // Matched by path, so any record of this page counts, not one particular object.
        visibility: { ...generalVisibility },
      }),
    ).toEqual(new Set(["text-generation"]));
    expect(
      getVisibleSettingsSectionIds({
        activePath: "/settings/appearance",
        observedPath: "/settings/general",
        visibility: generalVisibility,
      }),
    ).toEqual(new Set());
    expect(
      getVisibleSettingsSectionIds({
        activePath: "/settings/appearance",
        observedPath: "/settings/appearance",
        visibility: generalVisibility,
      }),
    ).toEqual(new Set());
    expect(
      getVisibleSettingsSectionIds({
        activePath: undefined,
        observedPath: undefined,
        visibility: generalVisibility,
      }),
    ).toEqual(new Set());
  });
});

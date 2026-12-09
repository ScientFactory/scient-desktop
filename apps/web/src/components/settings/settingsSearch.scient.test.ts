import { describe, expect, it } from "vite-plus/test";
import { mFallback, type Msg } from "gt-react";

import { searchSettings, SETTINGS_SEARCH_ITEMS, type SettingsSearchItem } from "./settingsSearch";

describe("Scient settings search", () => {
  // regression: 352cbecb13 fix(privacy): withhold unapproved policy links
  it("does not offer the withheld privacy-policy link", () => {
    expect(SETTINGS_SEARCH_ITEMS.map((item) => item.id)).not.toContain("privacy-policy");
    expect(searchSettings("privacy policy")).toEqual([]);
    expect(searchSettings("diagnostics")[0]).toMatchObject({ id: "diagnostics" });
  });

  it("keeps the safety-held telemetry export action out of settings search", () => {
    expect(searchSettings("OpenTelemetry export")).toEqual([]);
    expect(SETTINGS_SEARCH_ITEMS.map((item) => item.id)).not.toContain("telemetry-export");
  });
});

describe("searchSettings ranking", () => {
  // regression: 71d12d8c4a feat(web): make keybindings searchable from settings search (#12175)
  // Sole guard of the secondary-item ordering: upstream dropped this row in its snap, and no
  // other test fails when keybinding commands outrank ordinary settings.
  it("ranks keybinding commands after other settings", () => {
    const ids = searchSettings("model").map((item) => item.id);
    const commandIndex = ids.indexOf("keybinding-modelPicker.toggle");
    expect(commandIndex).toBeGreaterThan(-1);
    for (const id of ["custom-models", "default-model", "text-generation-model"]) {
      expect(ids.indexOf(id)).toBeGreaterThan(-1);
      expect(commandIndex).toBeGreaterThan(ids.indexOf(id));
    }
  });
});

describe("searchSettings in a right-to-left translation", () => {
  it("matches across the bidi isolates around a translated variable", () => {
    const items: ReadonlyArray<SettingsSearchItem> = [
      { id: "word-wrap", title: "Word wrap", to: "/settings/general" },
    ];
    const hebrew = (message: string | Msg) =>
      message === "Word wrap" ? "גלישת שורות ב־\u2068fixture-project\u2069" : mFallback(message);
    expect(searchSettings("שורות ב־fixture", items, hebrew).map((item) => item.id)).toEqual([
      "word-wrap",
    ]);
  });
});

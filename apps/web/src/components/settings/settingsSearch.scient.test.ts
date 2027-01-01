import { mSource, type Msg } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { searchSettings, SETTINGS_SEARCH_ITEMS } from "./settingsSearch";

describe("Scient settings search", () => {
  it.each([
    ["Notifications", "app-icon-badge"],
    ["Interface", "conversation-text-direction"],
    ["Beta", "sidebar-nav-rail"],
    ["App", "automatic-updates"],
  ])("finds %s settings by their translated heading", (heading, id) => {
    const translate = (message: string | Msg) =>
      mSource(message) === heading ? "Abschnittstitel" : mSource(message);
    // Include desktop rows in the search corpus under the Node test runner.
    const items = SETTINGS_SEARCH_ITEMS.map((item) => ({ ...item, desktopOnly: false }));
    expect(searchSettings("Abschnittstitel", items, translate).map((item) => item.id)).toContain(
      id,
    );
  });

  // regression: 352cbecb13 fix(privacy): withhold unapproved policy links
  it("does not offer the withheld privacy-policy link", () => {
    expect(SETTINGS_SEARCH_ITEMS.map((item) => item.id)).not.toContain("privacy-policy");
    expect(searchSettings("privacy policy")).toEqual([]);
    expect(searchSettings("diagnostics")[0]).toMatchObject({ id: "diagnostics" });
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

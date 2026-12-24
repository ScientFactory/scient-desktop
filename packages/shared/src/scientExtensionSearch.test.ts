import { expect, it } from "vite-plus/test";

import { extensionSearchTerms, rankExtensions } from "./scientExtensionSearch.ts";

const find = (query: string, items: ReadonlyArray<readonly [name: string, description: string]>) =>
  rankExtensions(items, extensionSearchTerms(query), ([name, description]) => ({
    name,
    description,
  })).map(([name]) => name);

it("puts the named extension first, then name matches, then descriptions, then letters inside words", () => {
  expect(
    find("notion", [
      ["Quicktion", "Save emails to Notion"],
      ["Allnotion", "Alerts"],
      ["Widgets for Notion", "Widgets"],
      ["Notion (TUI)", "Terminal client"],
      ["Notion", "Pages"],
      ["Slack", "Chat"],
    ]),
  ).toEqual(["Notion", "Notion (TUI)", "Widgets for Notion", "Quicktion", "Allnotion"]);
  expect(
    find("papers", [
      ["Wallpapers.ai", "Backgrounds"],
      ["PubMed", "A paper and its citations"],
    ]),
  ).toEqual(["PubMed", "Wallpapers.ai"]);
});

it("needs every word, in any order and punctuation, and keeps equal matches in order", () => {
  const items = [
    ["Drive", "Files"],
    ["google-drive", "Files"],
    ["Google Drive", "Files"],
    ["Maps", "Google directions"],
  ] as const;
  expect(find("drive google", items)).toEqual(["google-drive", "Google Drive"]);
  expect(find("Google  Drive", items)).toEqual(["google-drive", "Google Drive"]);
  expect(find("  ", items)).toHaveLength(4);
});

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

it("splits joined words but keeps C++ and C#, and prefers the number typed", () => {
  const items = [
    ["Alpaca", "Paper trading"],
    ["Superhuman", "Best email+calendar assistant"],
    ["SciSpace", "Research papers"],
    ["Clang", "C++ and C# tools"],
    ["Vitamin", "Vitamin C tips"],
    ["Carrier", "AT&T plans & bills"],
    ["论文搜索", "查找论文"],
  ] as const;
  expect(find("calendar", items)).toEqual(["Superhuman"]);
  expect(find("papers", items)).toEqual(["SciSpace", "Alpaca"]);
  expect(find("c++", items)).toEqual(["Clang"]);
  expect(find("c#", items)).toEqual(["Clang"]);
  expect(find("AT&T", items)).toEqual(["Carrier"]);
  expect(find("plans & bills", items)).toEqual(["Carrier"]);
  // Two letters inside a word are no match, but two characters are a word in Chinese.
  expect(find("la", items)).toEqual([]);
  expect(find("搜索", items)).toEqual(["论文搜索"]);
});

it("can leave a store's own order alone, but for the exact name", () => {
  const store = [
    ["Resend", "Email for developers"],
    ["Email Domain Doctor", "Checks"],
    ["Email", "Mailbox"],
    ["Freemails", "Mail"],
  ] as const;
  const names = rankExtensions(
    store,
    extensionSearchTerms("email"),
    ([name, description]) => ({ name, description }),
    { names: "exact" },
  ).map(([name]) => name);
  expect(names).toEqual(["Email", "Resend", "Email Domain Doctor", "Freemails"]);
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
  expect(find("?!", items)).toEqual([]);
});

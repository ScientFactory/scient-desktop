import { expect, it } from "vite-plus/test";
import { speechModelMatchesSearch } from "./speechModelSearch.ts";

it("keeps voice models searchable by code and localized name alongside malformed tags", () => {
  const model = { name: "Local", description: "", languages: ["", "en_US", "fr", "tl", "fil"] };
  expect(speechModelMatchesSearch(model, "en_US", "en")).toBe(true);
  expect(speechModelMatchesSearch(model, "français", "fr")).toBe(true);
  expect(speechModelMatchesSearch(model, "Tagalog", "en")).toBe(true);
  expect(speechModelMatchesSearch(model, "Filipino", "en")).toBe(true);
});

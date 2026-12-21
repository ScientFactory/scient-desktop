import { expect, it } from "vite-plus/test";
import { speechLanguageLabel, speechModelMatchesSearch } from "./speechModelSearch.ts";

it.each(["", "en_US"])(
  "displays the original speech language code for an invalid tag %j",
  (code) => {
    expect(speechLanguageLabel(code, "en")).toBe(code);
    expect(speechLanguageLabel(code, code)).toBe(code);
  },
);

it("uses the catalog name when the display locale is invalid", () => {
  expect(speechLanguageLabel("fr", "en_US")).toBe("French");
});

it("keeps voice models searchable by code and localized name alongside malformed tags", () => {
  const model = { name: "Local", description: "", languages: ["", "en_US", "fr", "tl", "fil"] };
  expect(speechModelMatchesSearch(model, "en_US", "en")).toBe(true);
  expect(speechModelMatchesSearch(model, "français", "fr")).toBe(true);
  expect(speechModelMatchesSearch(model, "Tagalog", "en")).toBe(true);
  expect(speechModelMatchesSearch(model, "Filipino", "en")).toBe(true);
});

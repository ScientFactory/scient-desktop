import { describe, expect, it } from "vite-plus/test";

import { foldSearchQuery, scoreSearchTerms } from "./paletteSearch.ts";

describe("scoreSearchTerms in a right-to-left translation", () => {
  it("ignores the bidi isolates a translation puts around a variable", () => {
    const title = "שיחה חדשה ב־\u2068fixture-project\u2069";
    const match = scoreSearchTerms(foldSearchQuery("שיחה חדשה ב־fixture"), [title]);
    // The highlight still indexes the title as shown, isolate included.
    expect(match?.ranges).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 9 },
      { start: 10, end: title.indexOf("-project") },
    ]);
    expect(
      scoreSearchTerms(foldSearchQuery("\u2068fixture-project\u2069"), ["Open fixture-project"]),
    ).not.toBeNull();
  });
});

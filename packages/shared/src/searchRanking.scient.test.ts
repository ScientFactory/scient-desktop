import { describe, expect, it } from "vite-plus/test";

import { normalizeSearchQuery } from "./searchRanking.ts";

describe("normalizeSearchQuery", () => {
  it("drops the bidi isolates a translation puts around a variable", () => {
    const title = normalizeSearchQuery("שיחה חדשה ב־\u2068fixture-project\u2069");
    expect(title.includes(normalizeSearchQuery("שיחה חדשה ב־fixture"))).toBe(true);
  });
});

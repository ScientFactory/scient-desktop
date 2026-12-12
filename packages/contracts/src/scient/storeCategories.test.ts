import { describe, expect, it } from "vite-plus/test";
import { storeCategories } from "./storeCategories.ts";

describe("store category placement", () => {
  it("normalizes store categories and leaves unknown categories unplaced", () => {
    expect(storeCategories("unknown", " Data & Analytics ")).toEqual(["data"]);
    expect(storeCategories("unknown", "database")).toEqual(["data"]);
    expect(storeCategories("unknown", "new category")).toEqual([]);
  });
});

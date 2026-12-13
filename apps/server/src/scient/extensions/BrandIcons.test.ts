import { describe, expect, it } from "vite-plus/test";
import { resolveBrandIcon } from "./BrandIcons.ts";
import curated from "./discover/curatedIcons.json" with { type: "json" };

describe("bundled extension brand icons", () => {
  it("uses product marks and keeps generic workflow names unbranded", () => {
    expect(resolveBrandIcon("gsheets")).toBeDefined();
    expect(resolveBrandIcon("gsheets")).toBe(resolveBrandIcon("Google Sheets"));
    expect(resolveBrandIcon("BigQuery Data Analytics")).toBe(curated.bigquery);
    expect(resolveBrandIcon("Looker")).toBeDefined();
    expect(resolveBrandIcon("Looker")).not.toBe(resolveBrandIcon("Google Cloud"));
    for (const name of ["Data", "Sales", "Product Design", "Creative Production"]) {
      expect(resolveBrandIcon(name)).toBeUndefined();
    }
  });
  it("resolves exact aliases without fuzzy matches or provider configuration", () => {
    expect(resolveBrandIcon("claude.ai gdrive@official")).toBe(resolveBrandIcon("Google Drive"));
    expect(resolveBrandIcon("Google Drive")).toBeDefined();
    expect(resolveBrandIcon("monday.com")).toBe(curated.monday);
    expect(resolveBrandIcon("save-to-spotify")).toBe(resolveBrandIcon("Spotify"));
    for (const name of ["Google Drive Helper", "Drive", "", "constructor", "__proto__"])
      expect(resolveBrandIcon(name)).toBeUndefined();
  });
});

import { describe, expect, it } from "vite-plus/test";
import { resolveBrandIcon } from "./BrandIcons.ts";
import curated from "./discover/curatedIcons.json" with { type: "json" };

describe("bundled extension brand icons", () => {
  it("resolves exact aliases without fuzzy matches or provider configuration", () => {
    expect(resolveBrandIcon("claude.ai gdrive@official")).toBe(resolveBrandIcon("Google Drive"));
    expect(resolveBrandIcon("Google Drive")).toBeDefined();
    expect(resolveBrandIcon("monday.com")).toBe(curated.monday);
    expect(resolveBrandIcon("save-to-spotify")).toBe(resolveBrandIcon("Spotify"));
    for (const name of ["Google Drive Helper", "Drive", "", "constructor", "__proto__"])
      expect(resolveBrandIcon(name)).toBeUndefined();
  });
});

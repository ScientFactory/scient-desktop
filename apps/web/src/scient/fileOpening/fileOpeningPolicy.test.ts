import { describe, expect, it } from "vite-plus/test";
import { resolveHtmlRenderedState, shouldOpenInBrowserByDefault } from "./fileOpeningPolicy";

describe("Scient file-opening policy", () => {
  it("lets an explicit HTML presentation request override without replacing the preference", () => {
    expect(resolveHtmlRenderedState(true, "source")).toBe(false);
    expect(resolveHtmlRenderedState(true, null)).toBe(true);
    expect(resolveHtmlRenderedState(false, null)).toBe(false);
  });

  it("leaves markdown, PDFs, and source files on their existing file surfaces", () => {
    expect(shouldOpenInBrowserByDefault("README.md")).toBe(false);
    expect(shouldOpenInBrowserByDefault("paper.pdf")).toBe(false);
    expect(shouldOpenInBrowserByDefault("src/report.html.ts")).toBe(false);
  });
});

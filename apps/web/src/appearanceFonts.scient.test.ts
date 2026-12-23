import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { cssFontFamilyName } from "./appearanceFonts";

// The list-marker probe measures with a canvas; these unit tests run without a DOM, so the
// canvas has no 2D context, as when a browser cannot provide one.
beforeEach(() => {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// regression: 901a58418a fix(web): render font picker previews reliably
describe("cssFontFamilyName", () => {
  it("quotes one exact family instead of interpreting its punctuation", () => {
    expect(cssFontFamilyName("Bodoni 72")).toBe('"Bodoni 72"');
    expect(cssFontFamilyName("Family, Alternate")).toBe('"Family, Alternate"');
  });
  it("escapes CSS string delimiters and control characters", () => {
    expect(cssFontFamilyName('A "Quoted" \\ Family')).toBe('"A \\"Quoted\\" \\\\ Family"');
    expect(cssFontFamilyName("Line\nBreak")).toBe('"Line\\a Break"');
  });
});

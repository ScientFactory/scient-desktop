import { describe, expect, it } from "vite-plus/test";

import { resolveInlineCssColor } from "./inlineCssColor";

describe("resolveInlineCssColor", () => {
  // regression: fecb1b2cdd feat(markdown): render inline CSS color swatches
  it.each([
    "#fff",
    "#1b4ed8",
    "rgb(1 96 204)",
    "rgb(1 96 204 / 40%)",
    "hsl(210 100% 40%)",
    "oklch(0.52 0.19 262)",
    "color(display-p3 0.1 0.4 0.9)",
  ])("accepts explicit CSS color %s", (value) => {
    expect(resolveInlineCssColor(value)).toBe(value);
  });

  it.each(["#12345", "color-mix(in srgb, red, blue)", "color(unknown 0.1 0.2 0.3)"])(
    "rejects unsupported or invalid inline code %s",
    (value) => {
      expect(resolveInlineCssColor(value)).toBeNull();
    },
  );

  // regression: fecb1b2cdd feat(markdown): render inline CSS color swatches
  it.each([" #1b4ed8", "The color is #1b4ed8"])(
    "requires the whole code span to be the color: %s",
    (value) => {
      expect(resolveInlineCssColor(value)).toBeNull();
    },
  );
});

import { describe, expect, it } from "vite-plus/test";

import { typedHexColor } from "@t3tools/client-runtime/hex-color";
import { themePickerAlphaSuffix } from "./ThemeColorPicker";

describe("ThemeColorPicker", () => {
  it("preserves the current alpha when the picker changes RGB", () => {
    expect(themePickerAlphaSuffix("oklch(0.62 0.2 280 / 0.5)")).toBe("80");
    expect(typedHexColor("#A1B2C3")).toBe("#a1b2c3");
  });

  it("does not commit incomplete or unsupported hex input", () => {
    expect(typedHexColor("#a1b2c")).toBeNull();
    expect(typedHexColor("#a1b2c3ff")).toBeNull();
  });
});

import { describe, expect, it, vi } from "vite-plus/test";

import { CONTEXT_CHIP_ACCENTS, contextChipColorVariable } from "./lib/contextChipAccents";
import {
  applyThemePalette,
  getStandardThemeColors,
  invalidateCustomThemes,
  themeColorToHex,
} from "./themePalette";

function contrastRatio(first: string, second: string): number {
  const toRgb = (value: string) => {
    const hex = themeColorToHex(value);
    if (!hex) throw new Error(`Expected a theme color, received ${value}`);
    return [0, 1, 2].map(
      (channel) => Number.parseInt(hex.slice(1 + channel * 2, 3 + channel * 2), 16) / 255,
    );
  };
  const luminance = (value: string) =>
    toRgb(value)
      .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Scient theme contrast", () => {
  it("keeps the stock light action, error and update colors readable", () => {
    const colors = getStandardThemeColors("light");
    expect(
      contrastRatio(colors.messageActionForeground, colors.messageAction),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(colors.messageActionForeground, colors.messageActionHover),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.errorForeground, colors.errorSurface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.updateForeground, colors.updateSurface)).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it("reads context chips at 5:1 on the standard surfaces as index.css paints them", () => {
    const painted = {
      light: ["#fcfcfc", "#ffffff", "#efeff0"],
      dark: ["#000000", "#0a0a0a", "#111111", "#141414", "#1e1e1e"],
    } as const;
    const properties = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: () => null } });
    vi.stubGlobal("document", {
      documentElement: {
        dataset: {},
        style: {
          setProperty: (name: string, value: string) => properties.set(name, value),
          removeProperty: (name: string) => properties.delete(name),
        },
      },
    });
    invalidateCustomThemes();
    try {
      for (const appearance of ["light", "dark"] as const) {
        applyThemePalette("system", appearance);
        for (const kind of Object.keys(CONTEXT_CHIP_ACCENTS) as Array<
          keyof typeof CONTEXT_CHIP_ACCENTS
        >) {
          for (const surface of painted[appearance]) {
            expect(
              contrastRatio(properties.get(contextChipColorVariable(kind))!, surface),
            ).toBeGreaterThanOrEqual(5);
          }
        }
      }
    } finally {
      vi.unstubAllGlobals();
      invalidateCustomThemes();
    }
  });
});

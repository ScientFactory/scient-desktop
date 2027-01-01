import { describe, expect, it } from "vite-plus/test";
import { getStandardThemeColors, themeColorToHex } from "./themePalette";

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
});

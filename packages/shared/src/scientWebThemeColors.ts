import type { ThemeColors } from "./themePalettes.ts";

/**
 * Web and desktop stock palettes, as overrides of the shared palettes. Canvas, surfaces, the user
 * bubble and text roles match what index.css paints; other roles keep the shared palette. Mobile
 * keeps the shared palette until its own appearance is reviewed.
 */
export const SCIENT_WEB_LIGHT_THEME_OVERRIDES: Partial<ThemeColors> = {
  toolbarForeground: "#191919",
  toolbarControlForeground: "#191919",
  text: "#191919",
  textMuted: "#666666",
  focus: "#0160cc",
  accent: "#0160cc",
  secondaryForeground: "#191919",
  mutedForeground: "#666666",
  secondaryLabel: "#666666",
  error: "#e72b2b",
  errorForeground: "#d60e1a",
  errorSurface: "#faebeb",
  update: "#0160cc",
  updateForeground: "#0160cc",
  updateSurface: "#dee9f6",
  messageSurface: "#efeff0",
  messageForeground: "#191919",
  messageAction: "#0160cc",
  messageActionHover: "#0154b4",
  codeForeground: "#191919",
  sidebarForeground: "#191919",
  sidebarMutedForeground: "#666666",
  terminalForeground: "#191919",
};

export const SCIENT_WEB_DARK_THEME_OVERRIDES: Partial<ThemeColors> = {
  toolbarForeground: "#efefef",
  toolbarControlForeground: "#efefef",
  text: "#efefef",
  textMuted: "#9c9c9c",
  secondaryForeground: "#efefef",
  mutedForeground: "#9c9c9c",
  secondaryLabel: "#9c9c9c",
  messageSurface: "#1e1e1e",
  messageForeground: "#efefef",
  codeForeground: "#efefef",
  sidebarForeground: "#efefef",
  sidebarMutedForeground: "#9c9c9c",
  terminalForeground: "#efefef",
};

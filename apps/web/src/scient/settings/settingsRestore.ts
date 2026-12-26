import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";

// Restore defaults in T3's `useSettingsRestore` (SettingsPanels.tsx) composes these for the
// settings only Scient has. Font weight and search suggestions are already labelled by the
// typography and browser label helpers; they only need resetting here.
export function getChangedScientSettingLabels(
  settings: Pick<UnifiedSettings, "contentDirection" | "linkPreviewsEnabled">,
): string[] {
  return [
    ...(settings.contentDirection !== DEFAULT_UNIFIED_SETTINGS.contentDirection
      ? ["Conversation text direction"]
      : []),
    ...(settings.linkPreviewsEnabled !== DEFAULT_UNIFIED_SETTINGS.linkPreviewsEnabled
      ? ["Link previews"]
      : []),
  ];
}

export const SCIENT_RESTORED_SETTING_DEFAULTS = {
  contentDirection: DEFAULT_UNIFIED_SETTINGS.contentDirection,
  fontWeightInterface: DEFAULT_UNIFIED_SETTINGS.fontWeightInterface,
  linkPreviewsEnabled: DEFAULT_UNIFIED_SETTINGS.linkPreviewsEnabled,
  browserSearchSuggestions: DEFAULT_UNIFIED_SETTINGS.browserSearchSuggestions,
} satisfies Partial<UnifiedSettings>;

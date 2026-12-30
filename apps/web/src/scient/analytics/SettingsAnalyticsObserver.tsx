import { useAttentionSamples } from "./useAttentionSamples";
import { useLocation } from "@tanstack/react-router";
import { useScientAnalyticsView } from "./client";
import { settingsCategory } from "./viewCategories";

export function SettingsAnalyticsObserver() {
  useAttentionSamples();
  const section = settingsCategory(useLocation().pathname);
  useScientAnalyticsView(
    section === null ? null : { name: "settings.viewed", properties: { section } },
  );
  return null;
}

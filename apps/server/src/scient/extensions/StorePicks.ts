import type { ProviderStoreEntry } from "@t3tools/contracts/scient/extensions";

// Keep the first six useful across several kinds of work. Later choices fill gaps
// when Discover already has a service or connector for one of the first six.
export const claudePicks = [
  "frontend-design",
  "skill-creator",
  "adobe-for-creativity",
  "duckdb-skills",
  "code-review",
  "learn-with-coursera",
  "superpowers",
  "huggingface-skills",
  "firecrawl",
  "browser-use",
  "mapbox",
  "discord",
];
export const antigravityPicks = [
  "gsheets",
  "gdocs",
  "scientific-literature",
  "gslides",
  "chrome-devtools-plugin",
  "data-agent-kit-plugin",
  "google_maps_platform",
  "firebase",
  "looker",
  "cad",
  "genomics",
  "chemistry",
];

/** Only promote listings from the intended source. Sort the filtered
 * copy before paging so equal ranks keep the marketplace's order. */
export function prioritizeStorePicks<T extends { readonly entry: ProviderStoreEntry }>(
  rows: T[],
  picks: readonly string[],
  official: (row: T) => boolean,
) {
  // When the entire store is unavailable, keep its picks visible.
  const hasAvailable = rows.some(({ entry }) => !entry.disabledReason);
  const rank = (row: T) => {
    const { entry } = row;
    if (entry.installed || (hasAvailable && entry.disabledReason)) return picks.length + 1;
    const position = official(row) ? picks.indexOf(entry.name) : -1;
    return position < 0 ? picks.length : position;
  };
  rows.sort((a, b) => rank(a) - rank(b));
}

// OpenAI can list multiple plugins with one name. Pin the remote listing as
// well as the native ID so an unrelated publisher never inherits its spot.
export const codexPicks = [
  ["data-analytics", "Plugin_fc9843a6fb34819195d6c7802398a8a7"],
  ["granola", "plugin_asdk_app_697761cab6f48191b5ed345919a3ce8b"],
  ["creative-production", "Plugin_9e6ca248b5248191ac8c599038990ad9"],
  ["airtable", "plugin_asdk_app_693ca6ce2db08191bb52d66743c65184"],
  ["life-sciences-literature", "Plugin_3d180245a1a881918476af7b5061e1e4"],
  ["product-design", "Plugin_fa77aec24fc08191bc6e57f377126d76"],
  ["icloud-calendar", "plugin_connector_6a99cb684648819088fe4d6a0e373614"],
  ["visualize", "plugin_connector_1p_e27075fa9af48191968b90b68ab08ba3"],
  ["hubspot", "plugin_asdk_app_697acb8e53d88191bf7a79e62012ae14"],
  ["lovable", "plugin_asdk_app_693a0a79ffe48191901173077edcf914"],
  ["life-sciences-databases", "Plugin_054ff933a434819187c4f95db80afc7f"],
  ["sales", "Plugin_af5b4b796b588191b3f2c610aa093799"],
] as const;

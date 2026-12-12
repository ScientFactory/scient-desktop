import type { ProviderStoreEntry } from "@t3tools/contracts";

// Keep the first six useful across several kinds of work. Later choices fill gaps
// when Discover already has a service or connector for one of the first six.
export const claudePicks = [
  "duckdb-skills",
  "canva",
  "huggingface-skills",
  "math-proof",
  "mapbox",
  "fiftyone",
  "data-engineering",
  "learn-with-coursera",
  "mlflow",
  "miro",
  "github",
  "bigquery-data-analytics",
];
export const antigravityPicks = [
  "scientific-literature",
  "gsheets",
  "gdocs",
  "data-agent-kit-plugin",
  "gslides",
  "science-overview",
  "mass-spectrometry",
  "genomics",
  "chemistry",
  "structural-biology",
];

/** Only promote listings from the intended source. Sort the filtered
 * copy before paging so equal ranks keep the marketplace's order. */
export function prioritizeStorePicks<T extends { readonly entry: ProviderStoreEntry }>(
  rows: T[],
  preview: boolean,
  picks: readonly string[],
  official: (row: T) => boolean,
) {
  // A failed inventory read marks the whole store unavailable. That must not
  // reshuffle a paged directory or hide its picks while setup is pending.
  const hasAvailable = preview && rows.some(({ entry }) => !entry.disabledReason);
  const rank = (row: T) => {
    const { entry } = row;
    if ((preview && entry.installed) || (hasAvailable && entry.disabledReason))
      return picks.length + 1;
    const position = official(row) ? picks.indexOf(entry.name) : -1;
    return position < 0 ? picks.length : position;
  };
  rows.sort((a, b) => rank(a) - rank(b));
}

// OpenAI can list multiple plugins with one name. Pin the remote listing as
// well as the native ID so an unrelated publisher never inherits its spot.
export const codexPicks = [
  ["life-sciences-literature", "Plugin_3d180245a1a881918476af7b5061e1e4"],
  ["data-analytics", "Plugin_fc9843a6fb34819195d6c7802398a8a7"],
  ["zotero", "Plugin_a572ec6bf27481919ce6fa6e5651eb7b"],
  ["scite", "plugin_asdk_app_6952b3a3f1e881918951582d59483c78"],
  ["canva", "plugin_connector_68df33b1a2d081918778431a9cfca8ba"],
  ["life-sciences-databases", "Plugin_054ff933a434819187c4f95db80afc7f"],
  ["ngs-analysis-workbench", "Plugin_32edf73dc4f48191980d50e2cad2b3e4"],
  ["granola", "plugin_asdk_app_697761cab6f48191b5ed345919a3ce8b"],
  ["notion", "plugin_asdk_app_69c18c28f1188191bf5b8445c4ab0a2e"],
  ["figma", "plugin_connector_68df038e0ba48191908c8434991bbac2"],
] as const;

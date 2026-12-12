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

/** Only promote available listings from the intended source. Sort the filtered
 * copy before paging so equal ranks keep the marketplace's order. */
export function prioritizeStorePicks<T extends { readonly entry: ProviderStoreEntry }>(
  rows: T[],
  preview: boolean,
  picks: readonly string[],
  official: (row: T) => boolean,
) {
  const rank = (row: T) => {
    const { entry } = row;
    if (preview && (entry.installed || entry.disabledReason)) return picks.length + 1;
    const position = !entry.disabledReason && official(row) ? picks.indexOf(entry.name) : -1;
    return position < 0 ? picks.length : position;
  };
  rows.sort((a, b) => rank(a) - rank(b));
}

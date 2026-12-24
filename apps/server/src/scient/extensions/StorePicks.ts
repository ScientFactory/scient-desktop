import type { ProviderStoreEntry } from "@t3tools/contracts/scient/extensions";

// Its catalogs carry no install counts or featured list, so Scient suggests these first.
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
 * copy before paging so equal ranks keep the marketplace's order.
 * Says whether a pick leads the result. */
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
  return rows[0] !== undefined && rank(rows[0]) < picks.length;
}

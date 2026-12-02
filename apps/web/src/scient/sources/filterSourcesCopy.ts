import { msg, type Msg } from "gt-react";

import type { ScientSourceSort } from "./filterSources";

// Kept apart from filterSources.ts, which the server's scale script imports without the web's GT runtime.
export const SCIENT_SOURCE_SORT_OPTIONS = [
  { value: "last-added", label: msg("Last added") },
  { value: "publication-year", label: msg("Publication year") },
  { value: "journal", label: msg({ context: "sort order" })`Journal` },
  { value: "title", label: msg({ context: "sort order" })`Title` },
  { value: "author", label: msg({ context: "sort order" })`Author` },
] as const satisfies ReadonlyArray<{
  readonly value: ScientSourceSort;
  readonly label: string | Msg;
}>;

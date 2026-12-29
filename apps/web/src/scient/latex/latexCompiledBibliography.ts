import { manualBibliography, type BibliographyEntry } from "./latexBibliographyModel";
import {
  latexDocumentBoundary,
  latexSourceArgument,
  latexSourceCommands,
  latexWithoutComments,
} from "./latexSourceSyntax";
import { latexCitationParts } from "./latexVisualDocument";

export interface CompiledBibliographyItem {
  label: string;
  displayLabel: string | null;
  body: string;
}

export type LinkedBibliography = readonly { bibtex?: BibliographyEntry | undefined }[];

/** Only commands in the manuscript contribute entries. The scanner skips comments and code. */
export function bibliographyRequest(source: string) {
  const commands = latexSourceCommands(source);
  const boundary = latexDocumentBoundary(source, commands);
  const keys = new Set<string>();
  let style = "";
  for (const command of commands) {
    if (boundary && command.from >= boundary.bodyTo) break;
    if (command.name === "bibliographystyle") {
      style = latexSourceArgument(source, command.to)?.value.trim().toLowerCase() ?? "";
      continue;
    }
    if (boundary && command.from < boundary.bodyFrom) continue;
    if (!command.name.toLowerCase().includes("cite")) continue;
    const argument =
      command.name === "nocite"
        ? latexSourceArgument(source, command.to)?.value
        : latexCitationParts(source.slice(command.from))?.argument;
    for (const key of argument?.split(",") ?? []) {
      if (key.trim()) keys.add(key.trim());
    }
  }
  return { keys: [...keys], style };
}

function describeEntry(entry: BibliographyEntry) {
  const fields = new Map(entry.fields.map((field) => [field.name, field.text]));
  const author = fields.get("author") || fields.get("editor") || fields.get("organization");
  const title = fields.get("title");
  const venue =
    fields.get("journal") ||
    fields.get("booktitle") ||
    fields.get("publisher") ||
    fields.get("school") ||
    fields.get("institution");
  const year = fields.get("year") || fields.get("date");
  const volume = fields.get("volume");
  const issue = fields.get("number");
  const details = [
    author,
    title,
    venue,
    volume && issue ? volume + "(" + issue + ")" : volume,
    fields.get("pages"),
    year,
  ];
  const body = details.filter(Boolean).join(", ").replace(/\s+/gu, " ").trim();
  const first = author?.split(/\s+and\s+/iu)[0]?.trim();
  const surname = first?.includes(",") ? first.split(",")[0] : first?.split(/\s+/u).at(-1);
  return {
    label: entry.key,
    body: body || fields.get("doi") || fields.get("url") || entry.key,
    sort: [surname, author, year, title].join(" ").replace(/[{}]/gu, "").toLowerCase(),
  };
}

/** The list and its citation targets must share a single order, even before a first build. */
export function linkedBibliographyItems(
  request: ReturnType<typeof bibliographyRequest>,
  catalog: LinkedBibliography,
  compiled: CompiledBibliographyItem[] | null,
  biblatex: boolean,
) {
  const { keys, style } = request;
  const available = new Map<string, BibliographyEntry | null>();
  for (const { bibtex } of catalog) {
    if (bibtex) available.set(bibtex.key, available.has(bibtex.key) ? null : bibtex);
  }
  const printed = biblatex ? null : compiled;
  if (!available.size) return printed ?? [];
  const ordered = new Set<string>();
  for (const key of keys) {
    if (key === "*") {
      for (const name of available.keys()) ordered.add(name);
    } else ordered.add(key);
  }
  const byAppearance = ["ieeetran", "unsrt", "unsrtnat"].includes(style);
  const byAuthor = ["plain", "abbrv", "plainnat", "abbrvnat", "ieeetrans"].includes(style);
  // The compiler's list stands while it covers the current citations. It may hold
  // more: a citation made through the author's macro, or a cross-referenced parent.
  const requested = [...ordered];
  const printedKeys = new Set(printed?.map((item) => item.label));
  if (
    printed &&
    printedKeys.size === printed.length &&
    requested.every((key) => printedKeys.has(key)) &&
    printed.every((item) => available.get(item.label) !== null)
  )
    return printed;
  const entries = requested.flatMap((key) => {
    const entry = available.get(key);
    return entry ? [describeEntry(entry)] : [];
  });
  if (byAuthor) entries.sort((a, b) => a.sort.localeCompare(b.sort, "en"));
  return entries.map(({ label, body }) => ({
    label,
    displayLabel: byAuthor || byAppearance || !style ? null : label,
    body,
  }));
}

/** Read BibTeX's printed entries; generated preamble helpers are never executed or edited. */
export function compiledBibliographyItems(
  source: string | null,
): CompiledBibliographyItem[] | null {
  if (!source || source.length > 1_000_000) return null;
  const clean = latexWithoutComments(source);
  const parsed = manualBibliography(clean);
  if (parsed.error || parsed.containers.length !== 1 || parsed.entries.length > 1000) return null;
  return parsed.entries.map((entry) => ({
    label: entry.key,
    displayLabel: entry.label || null,
    body: entry.body
      .replace(/\\(?:newblock|BIBentrySTDinterwordspacing|BIBentryALTinterwordspacing)\b\s*/gu, " ")
      .trim(),
  }));
}

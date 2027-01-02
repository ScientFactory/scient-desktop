import { bibtexEntries, type BibliographyEntry } from "@scientfactory/scient-sources/bibtex";
import { manualBibliography } from "../latexBibliographyModel";

const months = [
  "Jan.",
  "Feb.",
  "Mar.",
  "Apr.",
  "May",
  "Jun.",
  "Jul.",
  "Aug.",
  "Sep.",
  "Oct.",
  "Nov.",
  "Dec.",
];

function plain(value: string) {
  return value
    .replace(/\\natexlab\{([^{}]+)\}/gu, "$1")
    .replace(/\\doi\{([^{}]+)\}/gu, "doi: $1")
    .replace(/\\(?:url|textit|textbf|textsc|texttt|emph|mbox)\s*\{/gu, "{")
    .replace(/\\(?:newblock|relax|em|it|rm|bf|penalty\s*\d+)\b/gu, " ")
    .replace(/\\([%&#_$])/gu, "$1")
    .replace(/[{}]/gu, "")
    .replace(/~/gu, " ")
    .replace(/``/gu, "“")
    .replace(/''/gu, "”")
    .replace(/---/gu, String.fromCodePoint(0x2014))
    .replace(/--/gu, "–")
    .replace(/\s+/gu, " ")
    .trim();
}

function initials(author: string) {
  if (author.startsWith("{")) return plain(author);
  const parts = author.split(/\s*,\s*/u);
  const words = (parts.at(-1) ?? "").trim().split(/\s+/u);
  const surname = parts.length > 1 ? parts[0] : words.pop();
  return plain(
    [...words.map((word) => (word[0] ?? "") + "."), surname, ...parts.slice(1, -1)].join(" "),
  );
}

// An offline numeric preview for the time before the first build. Preserve
// protected acronyms while applying IEEE sentence casing to article titles.
function preview(entry: BibliographyEntry, ieee: boolean) {
  const fields = new Map(entry.fields.map((field) => [field.name, field]));
  const get = (name: string) => fields.get(name)?.text?.trim() ?? "";
  const authors = get("author")
    .split(/\s+and\s+/iu)
    .filter(Boolean)
    .map((author) => (ieee ? initials(author) : plain(author)));
  const names =
    authors.length > 1
      ? authors.slice(0, -1).join(", ") + (authors.length > 2 ? ", and " : " and ") + authors.at(-1)
      : (authors[0] ?? "");
  const title = get("title");
  const sentence = ieee
    ? title.replace(/\{[^{}]*\}|\\[A-Za-z]+|[A-Z]/gu, (token, at: number) =>
        at && token.length === 1 ? token.toLowerCase() : token,
      )
    : title;
  const venue = plain(
    get("journal") || get("booktitle") || get("publisher") || get("institution") || get("school"),
  );
  const month = fields.get("month");
  const monthValue =
    month?.text ??
    (month ? entry.raw.slice(month.valueFrom - entry.from, month.valueTo - entry.from) : "");
  const monthLabel =
    months.find((name) => name.slice(0, 3).toLowerCase() === monthValue.toLowerCase()) ??
    monthValue;
  const publication = [
    get("volume") && "vol. " + get("volume"),
    get("number") && "no. " + get("number"),
    get("pages") && "pp. " + get("pages"),
    [monthLabel, get("year")].filter(Boolean).join(" "),
    get("note"),
    !venue && (get("doi") || get("url")),
  ]
    .filter(Boolean)
    .join(", ");
  const lead = [names, sentence && "“" + plain(sentence) + (venue || publication ? "," : ".") + "”"]
    .filter(Boolean)
    .join(", ");
  return {
    key: entry.key,
    body: lead + (lead && (venue || publication) ? (sentence ? " " : ", ") : ""),
    emphasis: venue,
    tail:
      (publication ? (venue ? ", " : "") + plain(publication) : "") +
      (venue || publication ? "." : ""),
  };
}

function compiledEntry(entry: BibliographyEntry) {
  const raw = entry.body.replace(/(^|[^\\])%[^\r\n]*/gu, "$1");
  const italics = /(?:\\(?:emph|textit)\{|\{\\em\s+)((?:[^{}]|\{[^{}]*\})*)\}/u.exec(raw);
  return {
    key: entry.key,
    label: plain(entry.label),
    body: italics ? plain(raw.slice(0, italics.index)) + " " : plain(raw),
    emphasis: italics ? plain(italics[1]!) : "",
    tail: italics ? plain(raw.slice(italics.index + italics[0].length)) : "",
  };
}

export function prepareInkBibliography(files: readonly string[], bbl?: string, ieee = true) {
  return bibliographyFromCatalog(
    files.flatMap((source) => bibtexEntries(source).entries),
    bbl,
    ieee,
  );
}

export function bibliographyFromCatalog(
  entries: readonly BibliographyEntry[],
  bbl: string | undefined,
  ieee: boolean,
) {
  const records = entries.map((entry) => preview(entry, ieee));
  const compiled = bbl && manualBibliography(bbl);
  return {
    records,
    ...(compiled && !compiled.error && compiled.entries.length
      ? { compiled: compiled.entries.map(compiledEntry) }
      : {}),
  };
}

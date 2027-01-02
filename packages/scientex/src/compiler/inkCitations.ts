import type { InkCitation, InkReferenceEntry } from "../display";
import type { LatexVisualSourceBlock } from "../latexVisualDocument";
import {
  latexSourceArgument,
  latexSourceCommands,
  latexWithoutComments,
} from "../latexSourceSyntax";

export interface InkBibliography {
  readonly records: readonly (Omit<InkReferenceEntry, "label"> & { label?: string })[];
  readonly compiled?: readonly (Omit<InkReferenceEntry, "label"> & { label?: string })[];
}

// natbib and biblatex: what each command prints around the author, the year and the number.
const CITATION =
  /^(?:([Cc]ite)(al[pt]|author|year|yearpar|num|[pt])?|[Pp]arencite|[Tt]extcite|[Aa]utocite|[Ff]ootcite)$/u;

// A conservative, cheap prefilter shared by display invalidation and the
// bibliography index. Every supported spelling contains cite or Cite.
export function mayCite(source: string) {
  return source.includes("\\") && /[Cc]ite/u.test(source);
}

// Both projection and invalidation use the same reader. In particular,
// locator brackets inside braces and commented-out calls cannot change order.
export function readCitationCall(source: string, name: string, after: number) {
  const match = CITATION.exec(name);
  if (!match && name !== "nocite") return;
  let at = after + Number(source[after] === "*");
  const notes: string[] = [];
  for (let i = 0; i < 2; i++) {
    const note = latexSourceArgument(source, at, "[", "]");
    if (!note) break;
    notes.push(note.value.trim());
    at = note.end;
  }
  const arg = latexSourceArgument(source, at);
  if (!arg) return null;
  return {
    name,
    notes,
    keys: latexWithoutComments(arg.value),
    end: arg.end,
    form: match?.[2] ?? "",
    capital: match?.[1] === "Cite",
    textual: !!match?.[1] && (!match[2] || match[2] === "t"),
  };
}

function* citationCommands({ node, source }: LatexVisualSourceBlock) {
  if (node.attrs?.environment === "lstlisting" || !mayCite(source)) return;
  for (const { name, to } of latexSourceCommands(source)) {
    const call = readCitationCall(source, name, to);
    if (call) yield call;
  }
}

type Contributor = { readonly block: LatexVisualSourceBlock };

// A splice can move a call between blocks without changing bibliography order.
// Notes affect the local text, but only command names and keys affect the index.
function* contributions(entries: readonly Contributor[]) {
  for (const { block } of entries) yield* citationCommands(block);
}

export function sameCitations(before: readonly Contributor[], after: readonly Contributor[]) {
  const prior = contributions(before);
  for (const match of contributions(after)) {
    const other = prior.next();
    if (other.done || other.value.name !== match.name || other.value.keys !== match.keys)
      return false;
  }
  return !!prior.next().done;
}

// Use actual citation order for the numeric preview. Generated bibliography
// entries are presentation data, never offsets into the editable source.
export function bibliographyFor(
  blocks: readonly LatexVisualSourceBlock[],
  data: InkBibliography,
  resolveLabel: ReturnType<typeof citationLabels>,
) {
  const wanted = new Set<string>();
  let all = false;
  for (const block of blocks) {
    for (const { name, keys } of citationCommands(block)) {
      for (const item of keys.split(",")) {
        const key = item.trim();
        if (key === "*" && name === "nocite") all = true;
        else if (key) wanted.add(key);
      }
    }
  }
  const byKey = new Map(data.records.map((entry) => [entry.key, entry]));
  if (all) for (const key of byKey.keys()) wanted.add(key);
  const compiled = data.compiled;
  const entries =
    compiled?.length &&
    (all || compiled.length === wanted.size) &&
    compiled.every(({ key }) => all || wanted.has(key))
      ? compiled
      : Array.from(wanted).flatMap((key) => byKey.get(key) ?? []);
  return entries.map((entry, index) => ({
    ...entry,
    ...resolveLabel(entry.label || String(index + 1), index),
  }));
}

export type CitationLabel = Pick<InkReferenceEntry, "label" | "authorYear">;

// Parse the package options once for both inline and generated bibliographies.
export function citationLabels(preamble: string) {
  // natbib records the short author, date and optional full author list in
  // the label. Numeric modes ignore that metadata for the printed number.
  const setup = latexWithoutComments(preamble);
  const natbib = /\\usepackage\s*(?:\[([^\]]*)\])?\s*\{[^{}]*\bnatbib\b[^{}]*\}/u.exec(setup);
  const numeric =
    /\b(?:numbers|super)\b/u.test(natbib?.[1] ?? "") ||
    /\\setcitestyle\{[^{}]*\b(?:numbers|super)\b/u.test(setup);
  return (label: string, index: number): CitationLabel => {
    if (!natbib || !label) return { label };
    if (numeric) return { label: String(index + 1) };
    const match = /^(.+?)\((\d{4}[a-z]?)\)/u.exec(label);
    if (!match) return { label };
    const author = match[1]!.trim(),
      year = match[2]!;
    return { authorYear: { author, year }, label: author + ", " + year };
  };
}

export interface CitationIndex {
  readonly block: number;
  readonly entries: readonly InkReferenceEntry[];
  readonly keys: ReadonlySet<string>;
}

export function renderCitation(
  call: NonNullable<ReturnType<typeof readCitationCall>>,
  entries: ReadonlyMap<string, CitationLabel>,
  bibliography?: CitationIndex,
) {
  const keys = call.keys.split(",").map((k) => k.trim());
  const { form, notes } = call;
  const name = (author: string) =>
    call.capital ? author.charAt(0).toUpperCase() + author.slice(1) : author;
  const labels = keys.map((key) => {
    const entry = entries.get(key);
    if (!entry?.label) return;
    if (!/^(?:al[pt]|author|year|yearpar)$/u.test(form)) return entry.label;
    const known = entry.authorYear;
    if (!known) return form.startsWith("al") ? entry.label : undefined;
    if (form === "author") return name(known.author);
    if (form.startsWith("year")) return known.year;
    return name(known.author) + (form === "alt" ? " " : ", ") + known.year;
  });
  // Keep an unresolved key visible instead of inventing an author or year.
  const resolved = labels.map((value, i) => value || keys[i]!);
  const textual = keys.length === 1 && call.textual ? entries.get(keys[0]!)?.authorYear : undefined;
  const [open, close] =
    form === "yearpar"
      ? ["(", ")"]
      : /^(?:al[pt]|author|year|num)$/u.test(form)
        ? ["", ""]
        : ["[", "]"];
  const pre = notes.length === 2 && notes[0];
  const post = notes.at(-1);
  if (textual) resolved[0] = textual.year;
  const citation: InkCitation = {
    prefix: (textual ? name(textual.author) + " " : "") + open + (pre ? pre + " " : ""),
    labels: resolved,
    suffix: (post ? ", " + post : "") + close,
    ...(bibliography
      ? {
          local: keys.map((key) =>
            bibliography.keys.has(key) ? { block: bibliography.block, key } : undefined,
          ),
        }
      : {}),
  };
  return { citation, complete: labels.every(Boolean) };
}

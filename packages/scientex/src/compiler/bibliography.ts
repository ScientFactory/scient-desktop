import { latexDefinitionEnd } from "@scientfactory/scient-document/latex";
import { latexCounterChange } from "../latexListCounters";
import {
  latexSourceArgument,
  latexSourceCommands,
  latexVerbatimArgumentEnd,
} from "../latexSourceSyntax";
import { activeSource } from "./activeSource";
import { callsStatefulOwnCommand } from "./declarations";
import { plainInlineText } from "./inline";
import { type LatexVisualSetup } from "./model";
import { hasLatexComment } from "./syntax";

// Stand-ins for the characters an address may hold literally, one code unit each.
const ADDRESS_CHARACTERS = "%#&_~^$";
const PLACEHOLDER = 0xe000;
const placeholders = /[\ue000-\ue006]/gu;

/**
 * The source with the special characters of `\url{…}` and `\href{…}` addresses replaced by
 * placeholders. Offsets do not move. hyperref reads `%` literally there, except inside another
 * command's argument, where TeX has already taken it for a comment.
 */
export function maskAddresses(source: string): string {
  if (!/\\(?:url|href|nolinkurl)(?![A-Za-z@])/u.test(source) || /[\ue000-\ue006]/u.test(source))
    return source;
  const token =
    /%[^\n]*|\\(url|href|nolinkurl)(?![A-Za-z@])\s*\{|\\[A-Za-z@]+[\t ]*\{?|\\[^]|[{}]/gu;
  const groups: boolean[] = [];
  let result = "",
    cursor = 0;
  for (let match; (match = token.exec(source));) {
    const text = match[0];
    if (match[1]) {
      const opening = token.lastIndex - 1;
      const literal = groups.includes(true) ? null : latexVerbatimArgumentEnd(source, opening);
      const close = literal ?? latexSourceArgument(source, opening)?.to;
      if (close === undefined) continue;
      result +=
        source.slice(cursor, opening + 1) +
        source.slice(opening + 1, close).replace(/\\[^]|[%#&_~^$]/gu, (ch) => {
          const at = ch.length === 1 ? ADDRESS_CHARACTERS.indexOf(ch) : -1;
          return at < 0 || (at === 0 && literal === null)
            ? ch
            : String.fromCharCode(PLACEHOLDER + at);
        });
      cursor = token.lastIndex = close;
      groups.push(true);
    } else if (text === "}") groups.pop();
    else if (text.endsWith("{") && text !== "\\{")
      // A brace after a command or another argument opens an argument; any other opens a group.
      groups.push(text.length > 1 || /[}\]]/u.test(source[match.index - 1] ?? ""));
  }
  return result + source.slice(cursor);
}

/** The address character a placeholder stands for, or undefined for any other character. */
export const maskedAddressCharacter = (ch: string): string | undefined =>
  ADDRESS_CHARACTERS[ch.charCodeAt(0) - PLACEHOLDER];

export const unmaskAddresses = (text: string) =>
  text.replace(placeholders, (ch) => maskedAddressCharacter(ch)!);

/** The class the preamble loads, with its options. */
export function latexClassOptions(preamble: string) {
  const match = /\\documentclass\s*(?:\[([^\]]*)\]\s*)?\{\s*([^{}]*?)\s*\}/u.exec(preamble);
  return {
    name: match?.[2]?.replace(/^.*\//u, "") ?? "",
    options: (match?.[1] ?? "").split(",").map((option) => option.trim()),
  };
}

// The MDPI journals that cite by author and year. Every other one numbers its references.
const MDPI_AUTHOR_YEAR =
  /^(?:admsci|arts|behavsci|econometrics|economies|genealogy|histories|humanities|ijfs|jintelligence|journalmedia|jrfm|languages|laws|literature|publications|religions|risks|socsci|tourismhosp)$/u;

/**
 * What natbib prints for an entry's optional label when its options, or a class that loads it,
 * settle that. Undefined otherwise.
 */
function natbibLabels(setup: LatexVisualSetup | undefined): "numeric" | "author-year" | undefined {
  if (!setup) return;
  const { preamble, loaded, declarations } = setup.math.packages;
  if (
    declarations.some((pkg) => pkg.name === "natbib" && /\b(?:numbers|super)\b/u.test(pkg.options))
  )
    return "numeric";
  if (loaded.has("natbib") || /\\(?:bibpunct|setcitestyle|citestyle)(?![A-Za-z@])/u.test(preamble))
    return;
  const { name, options } = latexClassOptions(preamble);
  if (/^revtex4(?:-[12])?$/u.test(name))
    return options.some((option) => /^(?:author-year|rmp)$/u.test(option)) ? undefined : "numeric";
  if (name === "elsarticle")
    return options.some((option) => /^(?:authoryear|nonatbib)$/u.test(option)) ||
      /\\biboptions(?![A-Za-z@])/u.test(preamble)
      ? undefined
      : "numeric";
  if (name === "mdpi")
    return options.some((option) => MDPI_AUTHOR_YEAR.test(option)) ? undefined : "numeric";
  if (name === "aa") return options.includes("bibnumber") ? "numeric" : "author-year";
  if (
    /^(?:aastex(?:6\d*|7\d*)?|emulateapj)$/u.test(name) ||
    (/^(?:mn2e|mnras)$/u.test(name) && options.includes("usenatbib"))
  )
    return "author-year";
  return;
}

/** natbib's reading of `\citeauthoryear{full}{short}{year}`, whose first argument is optional. */
function authorYearLabel(label: string): string | null {
  const command = /^\s*(?:\\protect\s*)?\\citeauthoryear(?![A-Za-z@])/u.exec(label);
  if (!command) return null;
  const parts: string[] = [];
  let at = command[0].length;
  for (let part; (part = latexSourceArgument(label, at)); at = part.end) parts.push(part.value);
  if (parts.length < 2 || parts.length > 3 || label.slice(at).trim()) return null;
  return `${parts.at(-2)!}(${parts.at(-1)!})`;
}

/**
 * Only unlabelled entries advance the standard counter. If intervening source makes
 * it uncertain, withhold numbers until a direct reset. natbib owns a separate counter.
 */
export function bibliographyLabels(setup?: LatexVisualSetup) {
  const citations = natbibLabels(setup);
  const natbib = citations !== undefined || setup?.math.packages.loaded.has("natbib");
  const counter = natbib ? "NAT@ctr" : "enumiv";
  const definitions = [
    setup?.math.packages.preamble ?? "",
    ...[...(setup?.opaque?.commands.values() ?? [])].map((own) => own?.body ?? counter),
  ];
  const inMacros = definitions.some((body) => body.includes(counter));
  let number: number | null = 0;
  return (label: string | undefined, index: number, before: string): string | null => {
    const change =
      before.includes(`\\c@${counter}`) || (inMacros && callsStatefulOwnCommand(before, setup!))
        ? "unknown"
        : latexCounterChange(before, counter);
    if (change === "unknown" || (change && natbib)) number = null;
    else if (change)
      number =
        change.set !== null
          ? change.set + change.add
          : number === null
            ? null
            : number + change.add;
    if (natbib && number === null && citations !== "author-year") return null;
    if (citations === "numeric") return String(index + 1);
    if (label === undefined) return number === null ? null : String(++number);
    if (hasLatexComment(label)) return null;
    // Font changes in a label do not alter the words it prints or the citations to it.
    const text = plainInlineText((natbib && authorYearLabel(label)) || label, true)
      ?.replace(/[\t\r\n ]+/gu, " ")
      .trim();
    if (!text) return null;
    const parts = citations && /^(.+?)\s*\((\d{4}[a-z]?)\)/u.exec(text);
    return parts ? `${parts[1]!}, ${parts[2]!}` : text;
  };
}

export interface BibliographyItem {
  readonly key: string;
  readonly label: string | undefined;
  readonly from: number;
  /** Just after the entry's key. */
  readonly bodyFrom: number;
}

/**
 * Every `\bibitem` in a list, from source with its comments masked. Null when one cannot be
 * read: it would silently join the entry before it and shift the numbers after it.
 */
export function bibliographyItems(masked: string): BibliographyItem[] | null {
  const items: BibliographyItem[] = [];
  // A printed example or a stored macro body cannot create an entry.
  // Count only the branch TeX reads, retaining offsets in the original.
  const slices = masked.includes("\\if")
    ? activeSource(masked, (name) => name === "bibitem", new Set())?.slices
    : [{ from: 0, length: masked.length }];
  if (!slices) return null;
  let part = 0;
  let skip = 0;
  for (const { name, from, to } of latexSourceCommands(masked)) {
    if (from < skip) continue;
    while (slices[part] && from >= slices[part]!.from + slices[part]!.length) part++;
    if (!slices[part] || from < slices[part]!.from) continue;
    if (name !== "bibitem") {
      skip = latexDefinitionEnd(masked, to, name);
      continue;
    }
    const label = latexSourceArgument(masked, to, "[", "]");
    const key = latexSourceArgument(masked, label?.end ?? to);
    if (!key || /[\\{}#%]/u.test(key.value)) return null;
    items.push({
      // An empty or padded key matches no `\cite`, which drops the spaces around its keys.
      key: key.value.replace(/\s+/gu, " ") || " ",
      label: label?.value,
      from,
      bodyFrom: key.end,
    });
    skip = key.end;
  }
  return items;
}

const LENGTH = String.raw`-?(?:\d+\.?\d*|\.\d+)\s*(?:pt|em|ex|cm|mm|in|pc|bp)(?![A-Za-z])(?:\s*(?:plus|minus)\s*(?:\d+\.?\d*|\.\d+)\s*(?:pt|em|ex|cm|mm|in|pc|bp|fil+)(?![A-Za-z]))*`;
const SPACING = String.raw`\\(?:baselineskip|itemsep|parsep|parskip|parindent|labelsep)(?![A-Za-z@])`;
const LAYOUT = new RegExp(
  String.raw`^(?:\s|\\(?:raggedright|normalsize|small|footnotesize|scriptsize|sloppy)(?![A-Za-z@])|\\markright\{[^{}\\%]*\}|\\label\{[^{}\\%\s]+\}|\\vspace\*?\{\s*${LENGTH}\s*\}|${SPACING}\s*=?\s*${LENGTH}|\\(?:setlength|addtolength)\s*(?:\{\s*${SPACING}\s*\}|${SPACING})\s*\{\s*${LENGTH}\s*\})*$`,
  "u",
);

/** Whether the source before the first entry only sets type size, spacing or a label. */
export const isBibliographyLayout = (masked: string) => LAYOUT.test(masked);

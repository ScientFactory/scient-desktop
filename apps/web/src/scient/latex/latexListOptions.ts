import { LATEX_LIST_COUNTERS } from "./latexListCounters";
import { latexLayoutLength } from "./latexPageLayouts";
import { LATEX_COUNTER_STYLES, latexListLabelParts } from "./latexListNumbering";

/** enumitem's spacing switches and the lengths each sets to zero. */
const spacingFlags = {
  nosep: ["topsep", "partopsep", "itemsep", "parsep"],
  nolistsep: ["topsep", "partopsep", "itemsep", "parsep"],
  noitemsep: ["itemsep", "parsep"],
} as const;

const shortCounters = { a: "alph", A: "Alph", i: "roman", I: "Roman", "1": "arabic" } as const;

/**
 * The `enumerate` package's label template (`(a)`, `i.`, `1:`): one counter
 * letter and printed punctuation. Read as the enumitem label it prints.
 */
function shortListLabel(source: string): string | null {
  const text = source.trim();
  if (text.length > 12) return null;
  const counter = /^[^\p{L}1\\{}=,%$&#^_~\r\n]*([aAiI1])[^\p{L}1\\{}=,%$&#^_~\r\n]*$/u.exec(
    text,
  )?.[1];
  return counter
    ? text.replace(counter, `\\${shortCounters[counter as keyof typeof shortCounters]}*`)
    : null;
}

/**
 * Recognize enumitem's ordinary numbering options without executing label
 * macros, an `enumerate` package template or Beamer's default overlay
 * specification (`<+->`), which reveals items in turn and draws them all.
 * `fixed` marks the latter two: they have no option syntax for numbering.
 */
export function parseLatexListOptions(source: string) {
  const options = enumitemOptions(source);
  if (options) return { ...options, fixed: false };
  const overlay = /^\s*<[^<>{}\\%]*>\s*$/u.test(source);
  const label = overlay ? null : shortListLabel(source);
  return overlay || label !== null
    ? { start: 1, resume: false, label, layout: {}, fixed: true }
    : null;
}

/** Both enumitem setters and local options split at the first equals sign. */
export function latexListOption(text: string) {
  const split = text.indexOf("=");
  const key = (split < 0 ? text : text.slice(0, split)).trim();
  const value = split < 0 ? undefined : text.slice(split + 1).trim();
  // Keep spaces inside a braced local label. A global setter trims them.
  return { key, value: key === "label" ? value?.replace(/^\{(.*)\}$/su, "$1") : value };
}

export function latexListSpacingKey(key: string) {
  return (
    key === "align" ||
    Object.hasOwn(spacingFlags, key) ||
    (listLengths.has(key) && key !== "parskip")
  );
}

function enumitemOptions(source: string) {
  let start = 1;
  let resume = false;
  let label: string | null = null;
  const seen = new Set<string>();
  const layout: Record<string, string> = {};
  for (const option of source.split(",")) {
    const text = option.trim();
    if (!text && !source.trim()) continue;
    const { key, value } = latexListOption(text);
    if (seen.has(key)) return null;
    seen.add(key);
    if (text === "resume") resume = true;
    else if (key === "start" && value && /^\d+$/u.test(value)) start = Number(value);
    else if (key === "label" && value !== undefined) {
      label = value;
      if (!latexListLabelPresentation(label) && latexListBullet(label) === null) return null;
    } else if (Object.hasOwn(spacingFlags, text)) {
      // Later options override earlier ones, as in enumitem. Own keys only:
      // an option named after an inherited property is an unknown option.
      for (const name of spacingFlags[text as keyof typeof spacingFlags]) layout[name] = "0pt";
    } else if (listLengths.has(key) && key !== "parskip" && value !== undefined) {
      // `*` asks enumitem to compute the length from the label width.
      if (value === "*" && ["leftmargin", "labelindent", "labelwidth"].includes(key)) continue;
      if (!latexLayoutLength(value) || value.startsWith("-")) return null;
      layout[key] = value;
    } else if (!/^widest\s*=\s*[^\\{}]*$/u.test(text)) return null;
  }
  if (!Number.isSafeInteger(start) || start < 1 || (resume && seen.has("start"))) return null;
  return { start, resume, label, layout };
}

/** Text around a label's counter that prints as written: no commands, groups or specials. */
const LABEL_TEXT = /^[^\\{}$%#&^_~\r\n]{0,12}$/u;

/**
 * An enumerate label: its counter style, the text around it and a font
 * wrapper (`\textbf{Aim \arabic*.}`). Null for anything else.
 */
export function latexListLabelPresentation(label: string) {
  const format = /^\\(textbf|textit|emph|textsc|textup)\s*\{(.*)\}$/su.exec(label.trim());
  const parts = latexListLabelParts(format?.[2] ?? label);
  if (parts.length !== 3) return null;
  const [prefix, counter, suffix] = parts;
  if (!LABEL_TEXT.test(prefix!) || !LABEL_TEXT.test(suffix!)) return null;
  return {
    style: LATEX_COUNTER_STYLES[counter as keyof typeof LATEX_COUNTER_STYLES],
    prefix: prefix!,
    suffix: suffix!,
    font: format?.[1] ?? null,
  };
}

// Setters and per-list labels share only marks with identical rendering.
export const LATEX_LIST_MARKS = {
  "\\textbullet": "•",
  "$\\bullet$": "•",
  "$\\cdot$": "·",
  "$\\ast$": "∗",
  "\\textasteriskcentered": "∗",
  "\\textendash": "–",
  "--": "–",
};

const EM_DASH = String.fromCodePoint(0x2014);
const bulletGlyphs: Record<string, string> = {
  ...LATEX_LIST_MARKS,
  "$\\circ$": "◦",
  "$\\star$": "⋆",
  "$-$": "−",
  "\\textemdash": EM_DASH,
  "---": EM_DASH,
  "$\\triangleright$": "▹",
  "$\\diamond$": "⋄",
  "$\\rightarrow$": "→",
  "$\\to$": "→",
};

/** The mark an itemize `label=` prints, or null when it is not a plain mark. */
export function latexListBullet(label: string): string | null {
  const mark = label.trim();
  return bulletGlyphs[mark] ?? (/^[^\\{}$%#&^_~\s]{1,3}$/u.test(mark) ? mark : null);
}

export function latexListOptionsSource(
  original: string | null | undefined,
  start: number,
  resume: boolean,
): string | null {
  const parsed = parseLatexListOptions(original ?? "");
  if (!parsed) return null;
  if (parsed.start === start && parsed.resume === resume) return original ? `[${original}]` : "";
  if (parsed.fixed) return null;
  const options = latexListOptionsWith(original ?? "", { start, resume, label: parsed.label });
  return options ? `[${options}]` : "";
}

/** Top-level options with their trimmed source spans; commas inside braces stay in their option. */
function optionTokens(source: string) {
  const tokens = [];
  let depth = 0;
  let begin = 0;
  // The writer can preserve grouped or escaped commas even in options that
  // the local numbering reader conservatively declines to interpret.
  for (const match of source.matchAll(/\\[\s\S]|[{},]|$/gu)) {
    if (match[0] === "{") depth++;
    else if (match[0] === "}") depth--;
    else if (!match[0] || (match[0] === "," && depth === 0)) {
      const raw = source.slice(begin, match.index);
      const text = raw.trim();
      if (text) {
        const from = begin + raw.length - raw.trimStart().length;
        const { key, value } = latexListOption(text);
        tokens.push({ from, to: from + text.length, text, key: value === undefined ? null : key });
      }
      begin = match.index + 1;
    }
  }
  return tokens;
}

/**
 * Changes only the numbering options' own text. Every other option, the order,
 * the gaps and the line breaks between options keep their source bytes; a
 * removed option takes one separator with it and a new one goes first.
 */
export function latexListOptionsWith(
  original: string,
  next: { start: number; resume: boolean; label: string | null },
): string {
  const tokens = optionTokens(original);
  const resume = tokens.find((token) => token.text === "resume");
  const start = tokens.find((token) => token.key === "start");
  const label = tokens.find((token) => token.key === "label");
  const inserts: string[] = [];
  const numbering = next.resume ? "resume" : next.start === 1 ? null : `start=${next.start}`;
  const target = next.resume ? (resume ?? start) : (start ?? resume);
  if (!target && numbering) inserts.push(numbering);
  if (!label && next.label !== null) inserts.push(`label=${listLabelValue(next.label)}`);

  function rewrite(token: (typeof tokens)[number]): string | null {
    const { text } = token;
    if (token === start || token === resume) {
      if (token !== target) return null;
      if (token !== start || next.resume || !numbering) return numbering;
      const digits = /\d+$/u.exec(text);
      if (!digits) return numbering;
      return Number(digits[0]) === next.start ? text : text.slice(0, digits.index) + next.start;
    }
    if (token !== label) return text;
    if (next.label === null) return null;
    if (parseLatexListOptions(text)?.label === next.label) return text;
    const prefix = /^label\s*=\s*/u.exec(text)![0];
    const braced = text[prefix.length] === "{" && text.endsWith("}");
    return prefix + (braced ? `{${next.label}}` : listLabelValue(next.label));
  }

  // Each retained token owns its following separator, even when its neighbour
  // disappears. Outer whitespace belongs to the whole option list.
  let result = "";
  let gap = "";
  for (const [index, token] of tokens.entries()) {
    const value = rewrite(token);
    if (value === null) continue;
    result += gap + value;
    gap = original.slice(token.to, tokens[index + 1]?.from);
  }
  if (!result) return inserts.join(",");
  return (
    original.slice(0, tokens[0]!.from) +
    [...inserts, result].join(",") +
    original.slice(tokens.at(-1)!.to)
  );
}

/** A label containing option syntax needs braces to stay one option. */
function listLabelValue(label: string): string {
  return /[,=[\]]/u.test(label) ? `{${label}}` : label;
}

/** List lengths TeX reads from a list's own setup. */
const listLengths = new Set([
  "labelindent",
  "itemsep",
  "parsep",
  "topsep",
  "partopsep",
  "leftmargin",
  "rightmargin",
  "labelsep",
  "labelwidth",
  "itemindent",
  "listparindent",
  "parskip",
]);

/**
 * Setup written before a list's first `\item`: list lengths, list counter commands and exam answer
 * switches, which print nothing. The spacing it gives the items that follow; null when it holds anything else.
 * Its bytes stay as written; the counter is read with the items (`latexListCounters.ts`).
 */
export function latexListLead(source: string): { layout: Record<string, string> } | null {
  const layout: Record<string, string> = {};
  const length = (name: string, value: string, assign: boolean) => {
    if (!listLengths.has(name) || !latexLayoutLength(value.replace(/^[-+]\s*/u, ""))) return false;
    // Only item spacing still applies once the list has started.
    if (assign && (name === "itemsep" || name === "parsep") && !value.startsWith("-"))
      layout[name] = value.trim();
    return true;
  };
  for (let at = 0; at < source.length;) {
    const rest = source.slice(at);
    const space = /^(?:\s+|%[^\n]*)/u.exec(rest);
    const set =
      /^\\(setlength|addtolength)\s*(?:\{\s*\\([A-Za-z]+)\s*\}|\\([A-Za-z]+))\s*\{([^{}]*)\}/u.exec(
        rest,
      );
    const direct =
      /^\\([A-Za-z]+)\s*=?\s*([-+]?\s*(?:\d+(?:\.\d*)?|\.\d+)\s*[a-z]{2})(?![a-z])/u.exec(rest);
    const count =
      /^\\(?:setcounter|addtocounter)\s*\{\s*([A-Za-z]+)\s*\}\s*\{(?:[^{}]|\{[^{}]*\})*\}|^\\(?:ref)?stepcounter\s*\{\s*([A-Za-z]+)\s*\}/u.exec(
        rest,
      );
    // The exam class's answer switch prints nothing; the answer scan reads it in place.
    const answers = /^\\(?:no)?printanswers(?![A-Za-z@])/u.exec(rest);
    const match = space ?? set ?? direct ?? count ?? answers;
    if (!match) return null;
    if (set && !length(set[2] ?? set[3]!, set[4]!, set[1] === "setlength")) return null;
    if (!set && direct && !length(direct[1]!, direct[2]!, true)) return null;
    if (count && !LATEX_LIST_COUNTERS.has(count[1] ?? count[2]!)) return null;
    at += match[0].length;
  }
  return { layout };
}

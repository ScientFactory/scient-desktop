import { latexDocumentLanguage, latexLanguageDirection } from "./latexLanguage";
import {
  latexPreambleEnd,
  latexSourceArgument,
  latexSourceCommands,
  latexWithoutComments,
} from "./latexSourceSyntax";

type ListKind = "itemize" | "enumerate";
type Counter = "arabic" | "alph" | "Alph" | "roman" | "Roman";

const LEVELS = ["i", "ii", "iii", "iv"] as const;
// The labels the standard classes give each level.
const STANDARD: Record<ListKind, readonly string[]> = {
  itemize: ["\\textbullet", "\\textendash", "\\textasteriskcentered", "\\textperiodcentered"],
  enumerate: ["\\arabic*.", "(\\alph*)", "\\roman*.", "\\Alph*."],
};
const LATIN: Record<Counter, string> = {
  arabic: "decimal",
  alph: "lower-alpha",
  Alph: "upper-alpha",
  roman: "lower-roman",
  Roman: "upper-roman",
};
// Polyglossia's Hebrew prints \alph in Hebrew letters, as its PDF shows `(א)`; its other
// letter and roman counters are not verified, so they stay source.
const HEBREW: Partial<Record<Counter, string>> = { arabic: "decimal", alph: "hebrew" };
// Languages whose packages print letters, digits or bullets in their own script.
const OWN_SCRIPT =
  /^(?:russian|ukrainian|belarusian|bulgarian|macedonian|serbianc|greek|polutonikogreek|mongolian|kazakh|french|francais|acadian|canadien|spanish)$/u;
const SYMBOLS: Readonly<Record<string, string>> = {
  "\\textbullet": "•",
  "$\\bullet$": "•",
  "\\textendash": "–",
  "--": "–",
  "\\normalfont\\bfseries\\textendash": "–",
  "\\textasteriskcentered": "∗",
  "$\\ast$": "∗",
  "\\textperiodcentered": "·",
  "$\\cdot$": "·",
  "$\\circ$": "∘",
};

const cssString = (text: string) =>
  `"${text.replace(/[\\"]/gu, "\\$&").replace(/[\t\r\n ]+/gu, " ")}"`;

/** Comma-separated options, with commas inside braces kept in their value. */
function options(value: string): string[] {
  const list: string[] = [];
  let depth = 0,
    start = 0;
  for (let at = 0; at <= value.length; at++) {
    const ch = value[at];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (at === value.length || (ch === "," && depth === 0)) {
      if (value.slice(start, at).trim()) list.push(value.slice(start, at).trim());
      start = at + 1;
    }
  }
  return list;
}

/** A label template as marker content, or null when Visual cannot prove what it prints. */
function labelContent(
  kind: ListKind,
  template: string,
  counters: Partial<Record<Counter, string>> | null,
): string | null {
  if (kind === "itemize") {
    const symbol = SYMBOLS[template.replace(/\s+/gu, "")];
    if (symbol) return cssString(`${symbol}  `);
    return /^[^\\{}$~#&^_%]+$/u.test(template) ? cssString(`${template}  `) : null;
  }
  if (!counters) return null;
  const parts: string[] = [];
  let text = "";
  for (let at = 0; at < template.length;) {
    const counter = /^\\(arabic|alph|Alph|roman|Roman)\*/u.exec(template.slice(at));
    if (counter) {
      const style = counters[counter[1] as Counter];
      if (!style) return null;
      if (text) parts.push(cssString(text));
      parts.push(`counter(list-item, ${style})`);
      text = "";
      at += counter[0].length;
    } else if (/[\\{}$~#&^_%]/u.test(template[at]!)) return null;
    else text += template[at++];
  }
  parts.push(cssString(`${text} `));
  return parts.join(" ");
}

/**
 * Marker content per itemize and enumerate level, as CSS custom properties, from enumitem's
 * labels and the counters the document's language prints. A label Visual cannot prove is
 * drawn as its source; a standard label in an English document sets nothing.
 */
let cached: [string, Record<string, string>] | null = null;
export function latexListLabelStyle(source: string): Record<string, string> {
  if (cached?.[0] === source) return cached[1];
  const preamble = latexWithoutComments(source.slice(0, latexPreambleEnd(source)));
  const language = latexDocumentLanguage(source);
  const counters =
    language.main === "hebrew"
      ? language.provider === "polyglossia"
        ? HEBREW
        : null
      : latexLanguageDirection(language.main) === "ltr" && !OWN_SCRIPT.test(language.main)
        ? LATIN
        : null;
  // Only French and Spanish of these change itemize's bullets.
  const standardBullets = !/^(?:french|francais|acadian|canadien|spanish)$/u.test(language.main);
  // enumitem applies global, level, kind and then kind-and-level settings; within each, the
  // last one wins. A label command the document redefines is its own.
  const labels: Record<ListKind, (string | null)[]> = {
    itemize: [...STANDARD.itemize],
    enumerate: [...STANDARD.enumerate],
  };
  const sourceOwned: Record<ListKind, boolean[]> = {
    itemize: [false, false, false, false],
    enumerate: [false, false, false, false],
  };
  const settings: { rank: number; kinds: string[]; levels: number[]; label: string | null }[] = [];
  for (const command of latexSourceCommands(preamble)) {
    if (command.depth !== 0) continue;
    if (command.name === "renewcommand" || command.name === "def") {
      const named = /^\s*\{?\\(labelitem|labelenum|theenum|p@enum)(i{1,3}|iv)\b/u.exec(
        preamble.slice(command.to),
      );
      if (named) {
        const kind = named[1] === "labelitem" ? "itemize" : "enumerate";
        sourceOwned[kind][LEVELS.indexOf(named[2] as (typeof LEVELS)[number])] = true;
      }
      continue;
    }
    const named = /^set(itemize|enumerate)$/u.exec(command.name)?.[1];
    if (command.name !== "setlist" && !named) continue;
    let at = command.to;
    if (preamble[at] === "*") at++;
    const targets = latexSourceArgument(preamble, at, "[", "]");
    const body = latexSourceArgument(preamble, targets?.end ?? at);
    if (!body) continue;
    const list = options(targets?.value ?? "");
    const kinds = named ? [named] : list.filter((target) => !/^\d+$/u.test(target));
    const levels = list.filter((target) => /^\d+$/u.test(target)).map(Number);
    for (const option of options(body.value)) {
      const split = option.indexOf("=");
      const key = (split < 0 ? option : option.slice(0, split)).trim();
      if (key !== "label" && key !== "label*") continue;
      const value = option
        .slice(split + 1)
        .trim()
        .replace(/^\{(.*)\}$/su, "$1")
        .trim();
      settings.push({
        rank: (kinds.length ? 2 : 0) + (levels.length ? 1 : 0),
        kinds,
        levels,
        // label* adds to the parent's label, which Visual does not compose.
        label: key === "label" ? value : null,
      });
    }
  }
  const style: Record<string, string> = {};
  for (const kind of ["itemize", "enumerate"] as const) {
    for (const setting of settings.toSorted((left, right) => left.rank - right.rank)) {
      if (setting.kinds.length && !setting.kinds.includes(kind)) continue;
      for (let level = 0; level < 4; level++)
        if (!setting.levels.length || setting.levels.includes(level + 1)) {
          labels[kind][level] = setting.label;
          sourceOwned[kind][level] = false;
        }
    }
    for (let level = 0; level < 4; level++) {
      const template = labels[kind][level] ?? null;
      const standard = template === STANDARD[kind][level] && !sourceOwned[kind][level];
      if (standard && (counters === LATIN || (kind === "itemize" && standardBullets))) continue;
      const content =
        template !== null && !sourceOwned[kind][level]
          ? labelContent(kind, template, counters)
          : null;
      style[`--scient-latex-${kind}-label-${level + 1}`] =
        content ??
        cssString(
          `${
            sourceOwned[kind][level] || template === null || standard
              ? `\\label${kind === "itemize" ? "item" : "enum"}${LEVELS[level]}`
              : template
          } `,
        );
    }
  }
  cached = [source, style];
  return style;
}

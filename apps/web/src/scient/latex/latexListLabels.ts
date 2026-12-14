import { latexDocumentOwnNames } from "./latexDocumentOwnCommands";
import { latexExamNested } from "./latexExamSettings";
import { latexDocumentLanguage, latexLanguageDirection } from "./latexLanguage";
import { latexOptionList } from "./latexOptionList";
import {
  latexDocumentBoundary,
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

/** Whether a command can change a list label: a setter, or a label or counter format's name. */
const labelCommand = (name: string) =>
  /^(?:set(?:list|itemize|enumerate)|(?:labelitem|labelenum|theenum|p@enum)(?:i|ii|iii|iv))$/u.test(
    name,
  );

/** The kinds of the lists `text` begins. */
const listsIn = (text: string) =>
  [...text.matchAll(/\\begin\s*\{(itemize|enumerate)\}/gu)].map((match) => match[1]!);

// Keys that change spacing only. Any other key (start, resume, series, ref, widest, font,
// label*, ...) changes what a label prints in a way Visual does not draw.
const SPACING =
  /^(?:leftmargin|rightmargin|labelsep|labelwidth|labelindent|itemindent|listparindent|itemsep|parsep|topsep|partopsep|nosep|noitemsep|nolistsep|align)$/u;

/** What one enumitem store holds: its label (null when not proved), and keys Visual cannot draw. */
interface LabelStore {
  readonly label?: string | null;
  readonly unknown?: boolean;
}

/** A setter's options applied to `store`: `label` read, spacing ignored, anything else unknown. */
function applyOptions(store: LabelStore, options: string, proved: boolean): LabelStore {
  // A setter TeX may not run may or may not have replaced the label there.
  let label = proved || store.label === undefined ? store.label : null;
  let unknown = store.unknown === true;
  for (const option of latexOptionList(options)) {
    const split = option.indexOf("=");
    const key = (split < 0 ? option : option.slice(0, split)).trim();
    if (SPACING.test(key)) continue;
    if (key !== "label" || split < 0) unknown = true;
    else
      label = proved
        ? option
            .slice(split + 1)
            .trim()
            .replace(/^\{(.*)\}$/su, "$1")
            .trim()
        : null;
  }
  return { ...(label === undefined ? {} : { label }), ...(unknown ? { unknown } : {}) };
}

/**
 * Marker content per itemize and enumerate level, as CSS custom properties, from enumitem's
 * labels and the counters the document's language prints. A label Visual cannot prove is
 * drawn as its source; a standard label in an English document sets nothing.
 */
let cached: [string, Record<string, string>] | null = null;
export function latexListLabelStyle(source: string, ordered = true): Record<string, string> {
  const boundary = latexDocumentBoundary(source);
  const preambleEnd = boundary?.from ?? latexPreambleEnd(source);
  // The body counts once it names a label or a setter; otherwise typing there reads nothing.
  const body = boundary
    ? latexWithoutComments(source.slice(boundary.bodyFrom, boundary.bodyTo))
    : "";
  // Command names made with \csname or \@namedef are not direct calls.
  const own = latexDocumentOwnNames(source);
  const read =
    [...own].some(labelCommand) ||
    latexSourceCommands(body).some((command) => labelCommand(command.name))
      ? source
      : source.slice(0, preambleEnd);
  const key = `${ordered ? 1 : 0}${read}`;
  if (cached?.[0] === key) return cached[1];
  const preamble = latexWithoutComments(source.slice(0, preambleEnd));
  const language = latexDocumentLanguage(source.slice(0, preambleEnd));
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
  // last one wins. A label command the document defines anywhere, however, is its own.
  const labels: Record<ListKind, (string | null)[]> = {
    itemize: [...STANDARD.itemize],
    enumerate: [...STANDARD.enumerate],
  };
  const owned = (names: readonly string[]) =>
    names.some((name) => labelCommand(name) && own.has(name));
  const sourceOwned: Record<ListKind, boolean[]> = {
    itemize: LEVELS.map((level) => owned([`labelitem${level}`])),
    enumerate: LEVELS.map((level) =>
      owned([`labelenum${level}`, `theenum${level}`, `p@enum${level}`]),
    ),
  };
  // enumitem keeps one store per kind and level a setter names; a plain setter replaces the
  // store, a starred one adds to it. A setting counts where TeX certainly runs it, before
  // every list it reaches; one in a group, definition or conditional, after such a list, or
  // through a setter the document defines itself leaves the labels it reaches unknown.
  const stores = new Map<string, LabelStore>();
  for (const [text, inBody] of read === source
    ? ([
        [preamble, false],
        [body, true],
      ] as const)
    : [[preamble, false] as const]) {
    const nested = latexExamNested(text);
    for (const command of latexSourceCommands(text)) {
      const named = /^set(itemize|enumerate)$/u.exec(command.name)?.[1];
      if (command.name !== "setlist" && !named) continue;
      let at = command.to;
      const starred = text[at] === "*";
      if (starred) at++;
      const targets = latexSourceArgument(text, at, "[", "]");
      const options = latexSourceArgument(text, targets?.end ?? at);
      if (!options) continue;
      const list = latexOptionList(targets?.value ?? "");
      const kinds = named ? [named] : list.filter((target) => !/^\d+$/u.test(target));
      const levels = list.filter((target) => /^\d+$/u.test(target)).map(Number);
      const before = inBody ? listsIn(text.slice(0, command.from)) : [];
      const proved =
        !command.depth &&
        !nested(command.from) &&
        !own.has(command.name) &&
        (!inBody || (ordered && !before.some((kind) => !kinds.length || kinds.includes(kind))));
      for (const kind of kinds.length ? kinds : [""])
        for (const level of levels.length ? levels : [0]) {
          const key = `${kind}:${level}`;
          // A setter TeX may not run leaves what was there possible too.
          const base = starred || !proved ? (stores.get(key) ?? {}) : {};
          stores.set(key, applyOptions(base, options.value, proved));
        }
    }
  }
  // enumitem applies the stores for all lists, the level, the kind, then the kind and level.
  for (const kind of ["itemize", "enumerate"] as const)
    for (let level = 0; level < 4; level++) {
      let unknown = false;
      for (const key of [":0", `:${level + 1}`, `${kind}:0`, `${kind}:${level + 1}`]) {
        const store = stores.get(key);
        if (store?.unknown) unknown = true;
        if (store?.label === undefined) continue;
        labels[kind][level] = store.label;
      }
      if (unknown) labels[kind][level] = null;
    }
  const style: Record<string, string> = {};
  for (const kind of ["itemize", "enumerate"] as const) {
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
  cached = [key, style];
  return style;
}

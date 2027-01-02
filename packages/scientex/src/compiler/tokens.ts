import { type JSONContent } from "../nodes";
import {
  latexMarkNode,
  LATEX_INLINE_MARKS,
  withLatexTextMark,
  latexTextDeclarationAt,
} from "../latexTextFormatting";
import { closingBrace } from "./syntax";
import { latexWrittenApostrophes } from "../latexApostropheText";

const ESCAPES: Readonly<Record<string, string>> = {
  "%": "%",
  "&": "&",
  _: "_",
  "#": "#",
  $: "$",
  "{": "{",
  "}": "}",
};

export function textNode(text: string, marks: readonly string[]): JSONContent | null {
  if (!text) return null;
  return {
    type: "text",
    text,
    ...(marks.length === 0 ? {} : { marks: marks.map(latexMarkNode) }),
  };
}

export const LATEX_EM_DASH = String.fromCodePoint(0x2014);

export const TEXT_SYMBOLS: Readonly<Record<string, string>> = {
  quad: "\u2003",
  qquad: "\u2003\u2003",
  enspace: "\u2002",
  space: " ",
  ss: "\u00df",
  SS: "\u1e9e",
  ae: "\u00e6",
  AE: "\u00c6",
  oe: "\u0153",
  OE: "\u0152",
  aa: "\u00e5",
  AA: "\u00c5",
  o: "\u00f8",
  O: "\u00d8",
  l: "\u0142",
  L: "\u0141",
  i: "\u0131",
  j: "\u0237",
  textbackslash: "\\",
  textasciitilde: "~",
  textasciicircum: "^",
  textminus: "\u2212",
  textendash: "\u2013",
  textemdash: LATEX_EM_DASH,
  textellipsis: "\u2026",
  dots: "\u2026",
  ldots: "\u2026",
  textquoteleft: "\u2018",
  textquoteright: "\u2019",
  textquotedblleft: "\u201c",
  textquotedblright: "\u201d",
  textquotesingle: "'",
  textasciigrave: "`",
  guillemotleft: "\u00ab",
  guillemotright: "\u00bb",
  guilsinglleft: "\u2039",
  guilsinglright: "\u203a",
  textless: "<",
  textgreater: ">",
  textbar: "|",
  textbraceleft: "{",
  textbraceright: "}",
  textunderscore: "_",
  textcopyright: "\u00a9",
  copyright: "\u00a9",
  textregistered: "\u00ae",
  texttrademark: "\u2122",
  textdegree: "\u00b0",
  textdagger: "\u2020",
  textdaggerdbl: "\u2021",
  dag: "\u2020",
  ddag: "\u2021",
  slash: "/",
  textquotedbl: '"',
  nobreakspace: "\u00a0",
  textbullet: "\u2022",
  textsection: "\u00a7",
  textparagraph: "\u00b6",
  S: "\u00a7",
  P: "\u00b6",
  pounds: "\u00a3",
  textsterling: "\u00a3",
  textdollar: "$",
};

export const textGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export const TEXT_ACCENTS: Readonly<Record<string, string>> = {
  "'": "\u0301",
  '"': "\u0308",
  "`": "\u0300",
  "^": "\u0302",
  "~": "\u0303",
  "=": "\u0304",
  ".": "\u0307",
  u: "\u0306",
  v: "\u030c",
  H: "\u030b",
  c: "\u0327",
  k: "\u0328",
  r: "\u030a",
  b: "\u0331",
  d: "\u0323",
};

export function textAccent(source: string): { source: string; text: string } | null {
  const command = /^\\(['"`^~=.]|[uvHckrbd](?![A-Za-z]))/u.exec(source);
  if (!command) return null;
  const argument =
    /^(?:[\t\r\n ]*\{([A-Za-z]|\\[ij])\}|[\t\r\n ]*([A-Za-z]|\\[ij](?![A-Za-z])))/u.exec(
      source.slice(command[0].length),
    );
  if (!argument) return null;
  const base = argument[1] ?? argument[2]!;
  return {
    source: command[0] + argument[0],
    text: (
      (base === "\\i" ? "i" : base === "\\j" ? "j" : base) + TEXT_ACCENTS[command[1]!]!
    ).normalize("NFC"),
  };
}

/** TeX control words consume their delimiter spaces; an empty group ends the word. */
export function textSymbol(source: string) {
  const symbol = /^\\([A-Za-z]+)(?:\{\}|[\t\r\n ]*)/u.exec(source);
  if (symbol && Object.hasOwn(TEXT_SYMBOLS, symbol[1]!))
    return { source: symbol[0], text: TEXT_SYMBOLS[symbol[1]!]! };
  return null;
}

export function inlineTextToken(
  source: string,
  marks: readonly string[],
): { source: string; text: string } | null {
  const accent = textAccent(source);
  if (accent) return accent;
  const escaped = source[0] === "\\" ? ESCAPES[source[1] ?? ""] : undefined;
  if (escaped !== undefined) return { source: source.slice(0, 2), text: escaped };
  const controlSpace = /^\\(?:[ \t](?:[\t ]*)|\r?\n)/u.exec(source);
  if (controlSpace) return { source: controlSpace[0], text: " " };
  if (source.startsWith("\\,")) return { source: "\\,", text: "\u2009" };
  const symbol = textSymbol(source);
  if (symbol) return symbol;
  if (source[0] === "~") return { source: "~", text: "\u00a0" };
  const whitespace = /^[\t\r\n ]+/u.exec(source);
  if (whitespace) return { source: whitespace[0], text: " " };
  for (const [token, text] of [
    ["---", LATEX_EM_DASH],
    ["--", "\u2013"],
    ["``", "\u201c"],
    ["''", "\u201d"],
    ["`", "\u2018"],
    ["'", "\u2019"],
  ] as const) {
    if (!marks.includes("code") && source.startsWith(token)) return { source: token, text };
  }
  if (/^[\\%{}&#^_$]/u.test(source)) return null;
  // Consume ordinary prose together rather than allocating and merging one
  // text node per character. Stop before TeX syntax, punctuation transforms,
  // collapsible whitespace, and a base followed by a combining mark. A
  // single space before a word maps exactly to one source character.
  const plain = /^(?: (?=[A-Za-z0-9])|(?![\\%{}&#^_$~\t\r\n '`-])[\x00-\x7f])+/u.exec(source)?.[0];
  if (plain) {
    let end = plain.length;
    if (/^\p{Mark}/u.test(source.slice(end))) end--;
    if (end > 0) return { source: source.slice(0, end), text: source.slice(0, end) };
  }
  // Ordinary ASCII avoids allocating a grapheme iterator for every keystroke.
  if (/^[\x00-\x7f](?!\p{Mark})/u.test(source)) return { source: source[0]!, text: source[0]! };
  const text = textGraphemes.segment(source)[Symbol.iterator]().next().value?.segment;
  return text ? { source: text, text } : null;
}

export interface InlineGroup {
  readonly from: number;
  readonly to: number;
  readonly end: number;
  readonly marks: readonly string[];
  readonly prefix: string;
}

export function inlineGroup(
  source: string,
  at: number,
  marks: readonly string[],
): InlineGroup | null {
  const rest = source.slice(at);
  const command = /^\\(foreignlanguage\{(?:english|hebrew)\}|[A-Za-z]+)[\t\r\n ]*\{/u.exec(rest);
  const mark = command ? LATEX_INLINE_MARKS[command[1]!] : undefined;
  if (rest[0] !== "{" && mark === undefined) return null;
  const opening = mark === undefined ? at : at + command![0].length - 1;
  const close = closingBrace(source, opening);
  if (close === null) return null;
  let from = opening + 1;
  let nextMarks =
    mark === undefined
      ? marks
      : withLatexTextMark(
          marks,
          command?.[1] === "emph" &&
            marks.some((type) => type === "italic" || type === "latexSlanted")
            ? "latexUpright"
            : mark,
        );
  // Declarations affect the rest of this group and stop at its closing brace.
  for (;;) {
    const declaration = latexTextDeclarationAt(source.slice(from, close));
    if (declaration === null) break;
    nextMarks = withLatexTextMark(nextMarks, declaration.mark);
    from += declaration.length;
  }
  return { from, to: close, end: close + 1, marks: nextMarks, prefix: source.slice(at, from) };
}

/** `text` as TeX source; in prose (not `code`) an apostrophe is written as `'`. */
export function escapeText(text: string, code = false): string {
  const escapes: Readonly<Record<string, string>> = {
    "\\": "\\textbackslash{}",
    "%": "\\%",
    "&": "\\&",
    _: "\\_",
    "#": "\\#",
    $: "\\$",
    "{": "\\{",
    "}": "\\}",
    "~": "\\textasciitilde{}",
    "^": "\\textasciicircum{}",
    "\u00a0": "~",
    "\u2009": "\\,",
    "\u2002": "\\enspace{}",
    "\u2003": "\\quad{}",
    "'": "\\textquotesingle{}",
    "`": "\\textasciigrave{}",
  };
  const escaped = text.replace(
    /[\\%&_#${}~^'`\u00a0\u2002\u2003\u2009]/gu,
    (character) => escapes[character]!,
  );
  // TeX engines need accent commands for graphemes without a precomposed letter.
  return (code ? escaped : latexWrittenApostrophes(escaped)).replace(
    /([A-Za-z])([\u0300-\u036f])/gu,
    (grapheme, base: string, accent: string) => {
      const command = Object.entries(TEXT_ACCENTS).find(([, mark]) => mark === accent)?.[0];
      return command ? `\\${command}{${base}}` : grapheme;
    },
  );
}

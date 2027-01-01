import { LATEX_LOGOS, LATEX_RAISED_DIGITS } from "./latexFieldPieces";
import { latexCommentRanges, latexSourceArgument } from "./latexSourceSyntax";
import { MATH_SYMBOLS } from "./mathSymbols";

// TeX ligatures and ties, as printed.
const EM_DASH = String.fromCodePoint(0x2014);
const EN_DASH = String.fromCodePoint(0x2013);
const NO_BREAK_SPACE = String.fromCodePoint(0xa0);

// Unlike fixed class marks, display text also raises a few letters and signs.
const SUPERSCRIPTS: Record<string, string> = {
  ...LATEX_RAISED_DIGITS,
  "+": "⁺",
  "-": "⁻",
  a: "ᵃ",
  b: "ᵇ",
  c: "ᶜ",
  d: "ᵈ",
  e: "ᵉ",
  f: "ᶠ",
};

const superscript = (text: string) =>
  Array.from(text.replace(/\\[,;:! ]|\s+/gu, ""))
    .map((character) => SUPERSCRIPTS[character] ?? character)
    .join("");

const logos = new RegExp(
  `\\\\(${Object.keys(LATEX_LOGOS).join("|")})(?![A-Za-z@])(?:\\{\\})?`,
  "gu",
);

/** Consume a command's optional argument and its one or two braced arguments.
 * Display text has already had comments removed and whitespace collapsed. */
function replaceCommand(
  source: string,
  name: string,
  replace: (first: string, second?: string) => string,
  argumentCount: 1 | 2 = 1,
): string {
  const pattern = new RegExp(`\\\\${name}(?![A-Za-z@])\\*?`, "gu");
  let result = "";
  let cursor = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const at = pattern.lastIndex;
    const option = latexSourceArgument(source, at, "[", "]");
    const first = latexSourceArgument(source, option?.end ?? at);
    if (!first) continue;
    const second = argumentCount === 2 ? latexSourceArgument(source, first.end) : null;
    result += source.slice(cursor, match.index) + replace(first.value, second?.value);
    cursor = second?.end ?? first.end;
    pattern.lastIndex = cursor;
  }
  return result + source.slice(cursor);
}

/**
 * Commands a journal class prints from its options, counters or other declarations (note and
 * affiliation marks, classification codes): shown as their source, never as a guessed mark.
 */
const CLASS_PIECES =
  /\\(?:thanks|footnote|footnotemark|footnotetext|corref|fnref|tnoteref|cormark|fnmark|authornotemark|IEEEauthorrefmark|MSC|PACS|JEL)(?![A-Za-z@])\*?/gu;

/** `text` with each class piece replaced by a placeholder, and the pieces' source. */
function holdPieces(text: string, pieces: RegExp | null): { text: string; held: string[] } {
  const held: string[] = [];
  if (!pieces) return { text, held };
  let result = "";
  let cursor = 0;
  for (const match of text.matchAll(pieces)) {
    if (match.index < cursor) continue;
    let end = match.index + match[0].length;
    for (const [open, close] of [
      ["[", "]"],
      ["{", "}"],
    ] as const)
      if (text[end] === open) end = latexSourceArgument(text, end, open, close)?.end ?? end;
    result += `${text.slice(cursor, match.index)}\uE000${held.length}\uE001`;
    held.push(text.slice(match.index, end));
    cursor = end;
  }
  return { text: result + text.slice(cursor), held };
}

/**
 * Plain text that roughly matches how a class prints a title, author or date
 * field it cannot edit: names, line breaks, and the standard classes' note marks.
 * In a journal class (`journal`), its mark and note commands show as source.
 * Display only: it is never written back to the source.
 */
export function latexFrontMatterText(source: string, journal = false): string {
  // A single line break in source is a space; printed breaks come from commands.
  const { text: withHeld, held } = holdPieces(
    latexDisplayWithoutComments(source).replace(/\s+/gu, " "),
    journal ? CLASS_PIECES : null,
  );
  let text = withHeld;
  // \texorpdfstring{TeX}{PDF} prints its first argument.
  text = replaceCommand(text, "texorpdfstring", (argument) => argument, 2);
  // Spacing and pictures print no text: their lengths and file names never show.
  for (const name of ["hspace", "vspace"]) text = replaceCommand(text, name, () => " ");
  text = replaceCommand(text, "includegraphics", () => "");
  text = text.replace(logos, (_, name: string) => LATEX_LOGOS[name]!);
  text = text.replace(/\\q?quad(?![A-Za-z@])/gu, " ");
  text = latexMathGlyphs(text);
  // A link prints its text, a note's text prints in the note, and a mark prints a mark.
  text = replaceCommand(text, "href", (_, shown) => shown ?? "", 2);
  text = replaceCommand(text, "footnotetext", () => "");
  text = text.replace(/\\footnotemark(?![A-Za-z@])(?:\s*\[[^\]]*\])?/gu, "*");
  for (const name of ["thanks", "footnote", "corref", "fnref", "tnoteref"])
    text = replaceCommand(text, name, () => "*");
  for (const name of ["textsuperscript", "inst"]) text = replaceCommand(text, name, superscript);
  text = text.replace(/\$\s*\^\s*\{([^{}$]*)\}\s*\$|\$\s*\^\s*([^{}$\s])\s*\$/gu, (_, group, one) =>
    superscript(group ?? one),
  );
  for (const name of ["orcid", "orcidlink", "orcidID"]) text = replaceCommand(text, name, () => "");
  text = replaceCommand(text, "IEEEauthorblockA", (argument) => `\n${argument}`);
  text = text
    .replace(/\\today(?![A-Za-z@])/gu, new Intl.DateTimeFormat().format())
    .replace(/\\(?:and|AND)(?![A-Za-z@])/gu, "\n\n")
    .replace(/\\\\\*?(?:\s*\[[^\]]*\])?/gu, "\n")
    .replace(/\\newline(?![A-Za-z@])/gu, "\n")
    .replace(/~/gu, NO_BREAK_SPACE)
    .replace(/---/gu, EM_DASH)
    .replace(/--/gu, EN_DASH)
    .replace(/\\([&%$#_{}])/gu, "$1")
    .replace(/\\[,;:! ]/gu, " ")
    // Formatting and size commands print their argument, or nothing.
    .replace(/\\[A-Za-z@]+\*?/gu, "")
    .replace(/[{}$]/gu, "");
  return text
    .split("\n")
    .map((line) => line.replace(/[\t ]+/gu, " ").trim())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim()
    .replace(/\uE000(\d+)\uE001/gu, (_, index: string) => held[Number(index)]!);
}

/**
 * Display text without TeX comments: a comment ends with its line break and
 * the next line's indentation, as TeX reads it. Never written back.
 */
export function latexDisplayWithoutComments(source: string): string {
  let result = "";
  let cursor = 0;
  for (const comment of latexCommentRanges(source)) {
    result += source.slice(cursor, comment.from);
    cursor = comment.to + (/^\r?\n[\t ]*/u.exec(source.slice(comment.to))?.[0].length ?? 0);
  }
  return result + source.slice(cursor);
}

let mathGlyphs: Map<string, string> | undefined;

/** Math symbols such as `\alpha` or `\leq` as the characters they print. Display only. */
export function latexMathGlyphs(text: string): string {
  mathGlyphs ??= new Map(
    MATH_SYMBOLS.flatMap((symbol) =>
      symbol.glyph && /^\\[A-Za-z]+$/u.test(symbol.command)
        ? [[symbol.command.slice(1), symbol.glyph] as const]
        : [],
    ),
  );
  return text.replace(
    /\\([A-Za-z]+)(?![A-Za-z@])/gu,
    (command, name: string) => mathGlyphs!.get(name) ?? command,
  );
}

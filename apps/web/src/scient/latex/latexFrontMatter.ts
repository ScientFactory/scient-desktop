import { latexCommentRanges, latexSourceArgument } from "./latexSourceSyntax";
import { MATH_SYMBOLS } from "./mathSymbols";

// TeX ligatures and ties, as printed.
const EM_DASH = String.fromCodePoint(0x2014);
const EN_DASH = String.fromCodePoint(0x2013);
const NO_BREAK_SPACE = String.fromCodePoint(0xa0);

const SUPERSCRIPTS: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "*": "*",
  ",": "˒",
  "+": "⁺",
  "-": "⁻",
  a: "ᵃ",
  b: "ᵇ",
  c: "ᶜ",
  d: "ᵈ",
  e: "ᵉ",
  f: "ᶠ",
  "†": "†",
  "‡": "‡",
};

const superscript = (text: string) =>
  [...text.replace(/\\[,;:! ]|\s+/gu, "")]
    .map((character) => SUPERSCRIPTS[character] ?? character)
    .join("");

// Logos print their name.
const LOGOS: Record<string, string> = {
  LaTeXe: "LaTeX2ε",
  LaTeX: "LaTeX",
  TeX: "TeX",
  BibTeX: "BibTeX",
  XeLaTeX: "XeLaTeX",
  LuaLaTeX: "LuaLaTeX",
};

/** Replaces `\name{…}` (and `\name[…]{…}`) with `replace(argument, option)`. */
function replaceCommand(
  source: string,
  name: string,
  replace: (argument: string, option: string | null, more: string[]) => string,
  argumentCount = 1,
): string {
  const pattern = new RegExp(`\\\\${name}(?![A-Za-z@])\\*?`, "gu");
  let result = "";
  let cursor = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    let at = match.index + match[0].length;
    const option = /^\s*\[/u.test(source.slice(at))
      ? latexSourceArgument(source, at, "[", "]")
      : null;
    if (option) at = option.end;
    const argument = /^\s*\{/u.test(source.slice(at)) ? latexSourceArgument(source, at) : null;
    if (!argument) continue;
    let end = argument.end;
    const more: string[] = [];
    for (let extra = 1; extra < argumentCount; extra++) {
      const next = /^\s*\{/u.test(source.slice(end)) ? latexSourceArgument(source, end) : null;
      if (next) {
        end = next.end;
        more.push(next.value);
      }
    }
    result +=
      source.slice(cursor, match.index) + replace(argument.value, option?.value ?? null, more);
    cursor = end;
    pattern.lastIndex = end;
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
  text = text.replace(
    /\\(LaTeXe|LaTeX|TeX|BibTeX|XeLaTeX|LuaLaTeX)(?![A-Za-z@])(?:\{\})?/gu,
    (_, name: string) => LOGOS[name]!,
  );
  text = text.replace(/\\q?quad(?![A-Za-z@])/gu, " ");
  text = latexMathGlyphs(text);
  // A link prints its text, a note's text prints in the note, and a mark prints a mark.
  text = replaceCommand(text, "href", (_, __, [shown]) => shown ?? "", 2);
  text = replaceCommand(text, "footnotetext", () => "");
  text = text.replace(/\\footnotemark(?![A-Za-z@])(?:\s*\[[^\]]*\])?/gu, "*");
  for (const name of ["thanks", "footnote", "corref", "fnref", "tnoteref"])
    text = replaceCommand(text, name, () => "*");
  for (const name of ["textsuperscript", "inst"])
    text = replaceCommand(text, name, (argument) => superscript(argument));
  text = text.replace(/\$\s*\^\s*\{([^{}$]*)\}\s*\$|\$\s*\^\s*([^{}$\s])\s*\$/gu, (_, group, one) =>
    superscript(group ?? one),
  );
  text = replaceCommand(text, "orcid", () => "");
  text = replaceCommand(text, "orcidlink", () => "");
  text = replaceCommand(text, "orcidID", () => "");
  text = replaceCommand(text, "IEEEauthorblockA", (argument) => `\n${argument}`);
  text = text
    .replace(/\\today(?![A-Za-z@])/gu, new Date().toLocaleDateString())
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

const ADDRESS_PARTS =
  "institution|department|streetaddress|city|state|postcode|country|position|organization|addressline";

/**
 * An address in parts, as acmart (`\institution{…}\city{…}`) and elsarticle
 * (`organization={…}, city={…}`) declare it, as the comma-separated line they print.
 * Display only.
 */
export function latexAffiliationParts(source: string): string {
  const text = latexDisplayWithoutComments(source);
  const parts: string[] = [];
  let found = false;
  const keyed = new RegExp(`^\\s*(?:${ADDRESS_PARTS})\\s*=`, "u").test(text);
  const pattern = keyed
    ? new RegExp(`(?:${ADDRESS_PARTS})\\s*=\\s*(?=\\{)`, "gu")
    : new RegExp(`\\\\(?:${ADDRESS_PARTS})(?![A-Za-z@])\\s*(?:\\[[^\\]]*\\]\\s*)?(?=\\{)`, "gu");
  let rest = text;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const argument = latexSourceArgument(text, match.index + match[0].length);
    if (!argument) return source;
    found = true;
    if (argument.value.trim()) parts.push(argument.value.trim());
    pattern.lastIndex = argument.end;
    rest = rest.replace(text.slice(match.index, argument.end), "");
  }
  if (!found) return source;
  // Anything else in the address (separators, line breaks) prints as written.
  const remainder = rest.replace(/[,\s]+/gu, " ").trim();
  return [...parts, ...(remainder ? [remainder] : [])].join(", ");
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

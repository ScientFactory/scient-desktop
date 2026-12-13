import { latexCommentRanges, latexSourceArgument } from "./latexSourceSyntax";
import { MATH_SYMBOLS } from "./mathSymbols";

/** Declarations that add to a paper's author block, beyond `\author{…}`. */
export const LATEX_AUTHOR_BLOCK_COMMANDS = [
  "affil",
  "institute",
  "email",
  "orcid",
  "address",
  "affiliation",
] as const;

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
  [...text.replace(/\s+/gu, "")].map((character) => SUPERSCRIPTS[character] ?? character).join("");

/** Replaces `\name{…}` (and `\name[…]{…}`) with `replace(argument, option)`. */
function replaceCommand(
  source: string,
  name: string,
  replace: (argument: string, option: string | null) => string,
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
    for (let extra = 1; extra < argumentCount; extra++) {
      const next = /^\s*\{/u.test(source.slice(end)) ? latexSourceArgument(source, end) : null;
      if (next) end = next.end;
    }
    result += source.slice(cursor, match.index) + replace(argument.value, option?.value ?? null);
    cursor = end;
    pattern.lastIndex = end;
  }
  return result + source.slice(cursor);
}

/**
 * Plain text that roughly matches how a class prints a title, author or date
 * field it cannot edit: names, line breaks, note and affiliation marks.
 * Display only: it is never written back to the source.
 */
export function latexFrontMatterText(source: string): string {
  // A single line break in source is a space; printed breaks come from commands.
  let text = latexDisplayWithoutComments(source).replace(/\s+/gu, " ");
  // \texorpdfstring{TeX}{PDF} prints its first argument.
  text = replaceCommand(text, "texorpdfstring", (argument) => argument, 2);
  text = latexMathGlyphs(text);
  for (const name of ["thanks", "footnote", "corref", "fnref"])
    text = replaceCommand(text, name, () => "*");
  for (const name of ["textsuperscript", "IEEEauthorrefmark"])
    text = replaceCommand(text, name, (argument) => superscript(argument));
  text = text.replace(/\$\s*\^\s*\{([^{}$]*)\}\s*\$|\$\s*\^\s*([^{}$\s])\s*\$/gu, (_, group, one) =>
    superscript(group ?? one),
  );
  text = replaceCommand(text, "orcid", () => "");
  text = replaceCommand(text, "orcidlink", () => "");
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
    .trim();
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

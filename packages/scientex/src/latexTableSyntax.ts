import { latexSourceArgument, type LatexSourceRange } from "./latexSourceSyntax";

// TeX looks across one line end and whole comment lines, never a blank line.
const ROW_TRIVIA = /^(?:[\t ]*\r?\n)?(?:[\t ]*%[^\n]*\n)*[\t ]*/u;

/**
 * The end of the row terminator at `at`: `\\`, `\\*` or `\tabularnewline`, with
 * the star and `[length]` TeX reads after spaces, one line end and comments.
 * The option belongs to the row it ends, never to the next row's first cell.
 */
export function latexTableRowTerminator(source: string, at: number): number | null {
  const token = /^\\(?:\\|tabularnewline(?![A-Za-z@]))/u.exec(source.slice(at, at + 16));
  if (!token) return null;
  let end = at + token[0].length;
  const next = () => end + ROW_TRIVIA.exec(source.slice(end))![0].length;
  let atOption = next();
  if (source[atOption] === "*") {
    end = atOption + 1;
    atOption = next();
  }
  return source[atOption] === "["
    ? (latexSourceArgument(source, atOption, "[", "]")?.end ?? end)
    : end;
}

const SIUNITX_NUMBER = String.raw`[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)`;

/** The number siunitx reads in an S column, with optional uncertainty and exponent. */
const SIUNITX_CELL = new RegExp(
  String.raw`^\s*${SIUNITX_NUMBER}\s*(?:\(\d+(?:[.,]\d+)?\))?(?:\s*\\pm\s*${SIUNITX_NUMBER})?(?:\s*[eEdD]\s*[+-]?\d+)?\s*$`,
  "u",
);

/**
 * siunitx stops the document when the number in an S column cell does not
 * parse (3.0.1, or "ee" in "three"), unless the cell is braced. A finished
 * edit there must keep a readable number or stay grouped text.
 */
export function requiresNumber(
  kind: string | undefined,
  source: string,
  range: LatexSourceRange,
): boolean {
  return kind === "S" && !(source[range.from - 1] === "{" && source[range.to] === "}");
}

export function acceptsNumber(value: string): boolean {
  // Only a single enclosing group protects the entire cell. In {text}\value{}
  // the last brace belongs to the command, outside the protected text.
  const group = latexSourceArgument(value, 0);
  if (group && !value.slice(group.end).trim()) return true;
  // Text before and after the number is printed as is; the number itself must parse.
  const number = value.replace(/^[^\d.,+\-eEdD()\\]*/u, "").replace(/[^\d.,+\-eEdD()]*$/u, "");
  return number.trim() === "" || SIUNITX_CELL.test(number);
}

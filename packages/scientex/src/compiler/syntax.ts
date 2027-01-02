import {
  latexCommentRanges as sourceCommentRanges,
  latexSavedVerbatimEnd,
  latexDocumentBoundary,
  latexSourceArgument,
} from "../latexSourceSyntax";
import { LATEX_LITERAL_BLOCK_ENVIRONMENTS, inlineLatexLiteral } from "../latexLiteral";

export function closingBrace(source: string, opening: number): number | null {
  let depth = 1;
  for (let index = opening + 1; index < source.length; index++) {
    if (source[index] === "%") {
      const newline = source.indexOf("\n", index);
      if (newline < 0) return null;
      index = newline;
    } else if (source[index] === "\\") {
      index++;
    } else if (source[index] === "{") {
      depth++;
    } else if (source[index] === "}") {
      depth--;
      if (depth === 0) return index;
    }
  }
  return null;
}

/** Comments are source trivia; percent signs in escaped or literal text are content. */
export function latexCommentRanges(source: string): { from: number; to: number }[] {
  return sourceCommentRanges(source, true).map(({ from, to }) => ({
    from,
    to: source[to] === "\r" && source[to + 1] === "\n" ? to + 2 : source[to] === "\n" ? to + 1 : to,
  }));
}

export function withoutVisualComments(source: string): string {
  if (!source.includes("%")) return source;
  let result = "";
  let cursor = 0;
  for (const range of latexCommentRanges(source)) {
    result += source.slice(cursor, range.from);
    cursor = range.to;
  }
  return result + source.slice(cursor);
}

export function matchingEnvironmentEnd(source: string, from: number, depth = 0): number | null {
  if (depth > 64) return null;
  const savedVerbatim = latexSavedVerbatimEnd(source, from);
  if (savedVerbatim !== undefined) return savedVerbatim;
  const opening = /^\\begin\{([^}]+)\}/u.exec(source.slice(from));
  if (!opening) return null;
  const name = opening[1]!;
  const closing = `\\end{${name}}`;
  if (LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(name)) {
    for (let cursor = from + opening[0].length; cursor < source.length;) {
      const newline = source.indexOf("\n", cursor);
      if (newline < 0) return null;
      const lineStart = newline + 1;
      const next = source.indexOf("\n", lineStart);
      const line = source.slice(lineStart, next < 0 ? source.length : next);
      if (line.trim() === closing) return lineStart + line.indexOf(closing) + closing.length;
      cursor = lineStart;
    }
    return null;
  }
  for (let cursor = from + opening[0].length; cursor < source.length; cursor++) {
    const literal = inlineLatexLiteral(source, cursor);
    if (literal) {
      cursor = literal.end - 1;
      continue;
    }
    if (source[cursor] === "%") {
      const newline = source.indexOf("\n", cursor);
      if (newline < 0) return null;
      cursor = newline;
    } else if (source.startsWith(closing, cursor)) return cursor + closing.length;
    else if (source.startsWith("\\begin", cursor)) {
      const end = source.startsWith("\\begin{", cursor)
        ? matchingEnvironmentEnd(source, cursor, depth + 1)
        : latexSavedVerbatimEnd(source, cursor);
      if (end === null) return null;
      cursor = end === undefined ? cursor + 1 : end - 1;
    } else if (source[cursor] === "\\") cursor++;
  }
  return null;
}

export function findDelimiter(source: string, delimiter: string, from: number): number {
  if (delimiter === "\\begin{document}") {
    const at = latexDocumentBoundary(source)?.from ?? -1;
    return at >= from ? at : -1;
  }
  for (let index = from; index < source.length; index++) {
    if (source[index] === "%") {
      const end = source.indexOf("\n", index);
      if (end < 0) return -1;
      index = end;
      continue;
    }
    if (source.startsWith(delimiter, index)) return index;
    if (source[index] === "\\") index++;
  }
  return -1;
}

export function requiredArgument(
  source: string,
  cursor: number,
): { source: string; from: number; to: number; next: number } | null {
  while (/\s/u.test(source[cursor] ?? "")) cursor++;
  if (source[cursor] !== "{") return null;
  const close = closingBrace(source, cursor);
  return close === null
    ? null
    : { source: source.slice(cursor + 1, close), from: cursor + 1, to: close, next: close + 1 };
}

export function trimSourceRange(source: string, from: number, to: number): [number, number] {
  while (from < to && /\s/u.test(source[from]!)) from++;
  while (to > from && /\s/u.test(source[to - 1]!)) {
    // A space after an odd run of backslashes is a control space: part of its command.
    let slashes = 0;
    while (to - 2 - slashes >= from && source[to - 2 - slashes] === "\\") slashes++;
    if (slashes % 2) break;
    to--;
  }
  return [from, to];
}

export function hasLatexComment(source: string): boolean {
  return source.includes("%") && latexCommentRanges(source).length > 0;
}

export interface OptionalArgumentRange {
  readonly source: string;
  readonly from: number;
  readonly to: number;
  readonly end: number;
}

export function optionalArgumentRange(
  source: string,
  cursor: number,
): OptionalArgumentRange | null {
  const value = latexSourceArgument(source, cursor, "[", "]");
  return value ? { source: value.value, from: value.from, to: value.to, end: value.end } : null;
}

export function isBalancedLatexSlice(slice: string): boolean {
  let depth = 0;
  let inMath = false;
  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i]!;
    if (ch === "\\" && i + 1 < slice.length) {
      i++;
      continue;
    }
    if (ch === "$") inMath = !inMath;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && !inMath;
}

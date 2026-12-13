import {
  applyDocumentSourcePatches,
  DocumentSourcePatchError,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";

import type { LatexSourceRange } from "@scientfactory/scient-document/latex";
export {
  latexSourceArgument,
  latexSourceCommands,
  latexCommentRanges,
  maskLatexSource,
  latexWithoutComments,
  latexCommands,
  latexDocumentBoundary,
  latexPreambleEnd,
  latexUncertainLiterals,
  type LatexSourceRange,
  type LatexSourceArgument,
} from "@scientfactory/scient-document/latex";

/**
 * Where TeX's next token starts when it skips spaces: past spaces, one line end and comments,
 * which end their line without a space; never past a blank line, TeX's `\par`, which a line end
 * right after a comment already is.
 */
export function latexSpacesEnd(source: string, at: number, to = source.length): number {
  let lineStart = false;
  for (;;) {
    while (at < to && (source[at] === " " || source[at] === "\t")) at++;
    if (at < to && source[at] === "%") {
      const end = source.indexOf("\n", at);
      if (end < 0 || end >= to) return to;
      at = end + 1;
      lineStart = true;
      continue;
    }
    if (
      !lineStart &&
      at < to &&
      (source[at] === "\n" || (source[at] === "\r" && source[at + 1] === "\n"))
    ) {
      lineStart = true;
      at += source[at] === "\r" ? 2 : 1;
      continue;
    }
    return at;
  }
}

export function latexSourcePatches(
  source: string,
  patches: readonly (LatexSourceRange & { value: string })[],
): DocumentSourcePatch[] {
  return patches.map(({ from, to, value }) => ({
    start: from,
    end: to,
    replacement: value,
    expected: source.slice(from, to),
  }));
}

export function patchLatexSource(
  source: string,
  patches: readonly (LatexSourceRange & { value: string })[],
): string | null {
  try {
    return applyDocumentSourcePatches(source, latexSourcePatches(source, patches));
  } catch (error) {
    if (error instanceof DocumentSourcePatchError) return null;
    throw error;
  }
}

/** Compose explicit ranges, retaining original coordinates without diffing the combined document. */
export function composeLatexSourcePatches(
  source: string,
  stages: readonly (readonly DocumentSourcePatch[])[],
): DocumentSourcePatch[] {
  type Piece = { text: string; from: number | null };
  let pieces: Piece[] = [{ text: source, from: 0 }];
  let current = source;
  for (const patches of stages) {
    const next = applyDocumentSourcePatches(current, patches);
    for (const patch of patches
      .toSorted((a, b) => a.start - b.start || a.end - b.end)
      .toReversed()) {
      const before: Piece[] = [],
        after: Piece[] = [];
      let offset = 0;
      for (const piece of pieces) {
        const end = offset + piece.text.length;
        if (offset < patch.start) {
          const length = Math.min(piece.text.length, patch.start - offset);
          if (length) before.push({ text: piece.text.slice(0, length), from: piece.from });
        }
        if (end > patch.end) {
          const start = Math.max(0, patch.end - offset);
          after.push({
            text: piece.text.slice(start),
            from: piece.from === null ? null : piece.from + start,
          });
        }
        offset = end;
      }
      pieces = [
        ...before,
        ...(patch.replacement ? [{ text: patch.replacement, from: null }] : []),
        ...after,
      ];
    }
    current = next;
  }
  const result: DocumentSourcePatch[] = [];
  let from = 0,
    replacement = "";
  for (const piece of pieces) {
    if (piece.from === null) replacement += piece.text;
    else {
      if (from !== piece.from || replacement)
        result.push({
          start: from,
          end: piece.from,
          replacement,
          expected: source.slice(from, piece.from),
        });
      replacement = "";
      from = piece.from + piece.text.length;
    }
  }
  if (from !== source.length || replacement)
    result.push({ start: from, end: source.length, replacement, expected: source.slice(from) });
  return result;
}

// TeX's own conditionals, and the engine tests packages define with `\newif` or `\let`. Each is
// closed by `\fi`, whatever follows it.
const TEX_CONDITIONALS = new Set([
  "if",
  "ifcat",
  "ifnum",
  "ifdim",
  "ifodd",
  "ifvmode",
  "ifhmode",
  "ifmmode",
  "ifinner",
  "ifvoid",
  "ifhbox",
  "ifvbox",
  "ifx",
  "ifeof",
  "iftrue",
  "iffalse",
  "ifcase",
  "ifdefined",
  "ifcsname",
  "iffontchar",
  "ifincsname",
  "ifpdfprimitive",
  "ifpdfabsnum",
  "ifpdfabsdim",
  "ifabsnum",
  "ifabsdim",
  "ifpdf",
  "ifxetex",
  "ifluatex",
  "ifPDFTeX",
  "ifXeTeX",
  "ifLuaTeX",
]);

/**
 * Whether the control word `\name` opens a conditional closed by `\fi`. TeX's own conditionals
 * and names declared with `\newif` do, whatever follows them. Another `\if…` name followed by a
 * brace group is a macro reading arguments (`\ifthenelse{`, etoolbox's `\ifdef{`), and `\iff` is
 * a relation symbol.
 */
export function latexOpensConditional(
  name: string,
  following: string,
  declared?: ReadonlySet<string>,
): boolean {
  if (!/^if[A-Za-z@]*$/u.test(name) || name === "iff") return false;
  if (TEX_CONDITIONALS.has(name) || declared?.has(name)) return true;
  return !/^\s*\{/u.test(following);
}

/**
 * The end of a `\loop … \repeat` whose body starts at `from`, in source with comments masked.
 * `\loop` reads its body up to `\repeat` as one argument, so a condition in the body is not
 * open where it stands. Null when no `\repeat` closes the loop.
 */
export function latexLoopEnd(clean: string, from: number): number | null {
  const tokens = /\\(?:repeat(?![A-Za-z@])|[A-Za-z@]+|[^])|[{}]/gu;
  tokens.lastIndex = from;
  let depth = 0;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(clean))) {
    if (token[0] === "{") depth++;
    else if (token[0] === "}") {
      if (--depth < 0) return null;
    } else if (depth === 0 && token[0] === "\\repeat") return token.index + token[0].length;
  }
  return null;
}

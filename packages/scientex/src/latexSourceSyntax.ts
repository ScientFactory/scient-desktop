import {
  applyDocumentSourcePatches,
  DocumentSourcePatchError,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document/patches";

import { latexWithoutComments, type LatexSourceRange } from "@scientfactory/scient-document/latex";
import { readLatexSignature } from "./latexCommandSignatures";
export {
  latexDelimitedOption,
  latexSourceArgument,
  latexSourceCommands,
  latexLexicalFacts,
  latexSavedVerbatimEnd,
  latexCommentRanges,
  maskLatexSource,
  latexWithoutComments,
  latexCommands,
  latexDocumentBoundary,
  latexPreambleEnd,
  latexVerbatimArgumentEnd,
  latexSpacesEnd,
  latexFileName,
  latexFileSpelling,
  type LatexSourceRange,
  type LatexSourceArgument,
} from "@scientfactory/scient-document/latex";

export { gainsBlankLine as latexGainsBlankLine } from "./blankLines";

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

// A control word's name at the end of some source, not a line break's second backslash, and
// the same with the spaces that end it.
const COMMAND_END = /(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/u;
const COMMAND_SPACED = /(?<!\\)(?:\\\\)*\\[A-Za-z@]+[\t ]*(?:\r?\n[\t ]*)?$/u;

/**
 * Whether `after` standing right after `before` needs an empty group to end a command's name
 * there: a letter would join the name, and a space would be skipped as the name's end.
 */
export const latexNeedsCommandSeparator = (before: string, after: string) =>
  (COMMAND_END.test(before) && /^[A-Za-z@\s]/u.test(after)) ||
  (COMMAND_SPACED.test(before) && /^\s/u.test(after));

// A slot written as a single token must still have exactly one argument
// after an edit. Even one character can start an option (\sqrt[) or
// extend the command name (\fracx). Only leave a plain, separate token bare.
export const latexNeedsTokenGroup = (before: string, value: string) =>
  !/^[a-zA-Z0-9]$/u.test(value) || latexNeedsCommandSeparator(before, value);

/** Brackets and stars exposed by an edit can become part of the *preceding*
 * command. A comment or line ending between the two does not prevent this. */
export function latexNeedsArgumentSeparator(before: string, text: string, suffix = "") {
  const next = (text.trimStart() || suffix.trimStart())[0];
  if (next !== "[" && next !== "*") return false;
  const prefix = before.includes("%") ? latexWithoutComments(before) : before;
  if (/(?<!\\)(?:\\\\)*\\(?:\\|tabularnewline)\s*$/u.test(prefix)) return true;
  if (next !== "[") return false;
  if (
    /(?<!\\)(?:\\\\)*\\(?:(?:\\|tabularnewline)\s*\*|item(?:\s*<[^<>]*>)?|begin\s*\{[^{}]*\}|toprule|midrule|bottomrule|addlinespace)\s*$/u.test(
      prefix,
    )
  )
    return true;
  // The optional color model precedes the color, but up to two optional
  // overhangs follow it. The cell text must start after both slots.
  const color = prefix.lastIndexOf("\\rowcolor");
  if (color < 0) return false;
  const args = readLatexSignature(prefix, color + "\\rowcolor".length, "omoo");
  return !!args?.open.length && args.end === prefix.trimEnd().length;
}

/** A section formatter that leaves the heading command and its depth
 * intact. A layout argument containing other commands can have effects
 * of its own, so a count of six groups alone is insufficient. */
export function latexStandardSectionStyle(name: string, template: string) {
  const start =
    /^\\@startsection\s*\{([a-z]+)\}\s*\{(\d)\}\s*\{\\z@\}\s*\{([^{}]+)\}\s*\{([^{}]+)\}\s*\{(?:\s*\\(?:raggedright|normalfont|reset@font|normalsize|[lL]arge|LARGE|bfseries|bf|itshape|sffamily))+\s*\}$/u.exec(
      template,
    );
  if (!start || start[1] !== name) return false;
  const level = ["section", "subsection", "subsubsection", "paragraph", "subparagraph"].indexOf(
    name,
  );
  const glue =
    /^-?(?:\d+(?:\.\d+)?|\.\d+)ex(?:\s*\\@plus\s*-?[\d.]+ex)?(?:\s*\\@minus\s*-?[\d.]+ex)?$/u;
  return (
    level >= 0 && Number(start[2]) === level + 1 && glue.test(start[3]!) && glue.test(start[4]!)
  );
}

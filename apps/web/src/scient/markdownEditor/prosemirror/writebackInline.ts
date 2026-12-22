import { markdownLineInsideDollarLookahead } from "@scientfactory/scient-markdown";

/**
 * In-line edits: typing inside one line that, the block reading back alone, cannot regroup
 * blocks or change what the ledger reads anywhere else. `writeback.ts` proves these in place
 * and every other edit against a ledger of the whole text.
 */

/**
 * Characters that change how a whole line, or lines after it, are read wherever they stand:
 * raw HTML, style tags and direction wrappers; math and the ledger's `$` lookahead; reference
 * and footnote definitions; code spans and escapes, which hide or reveal the rest of the line.
 */
const LINE_SYNTAX = /[$<[\]`\\]/u;
/** Characters an in-line edit may not add or remove: the above, cell separators, line breaks. */
const EDIT_SYNTAX = /[$<[\]`\\|\r\n]/u;
/**
 * A line of only these characters may be blank, a thematic break, a setext underline, a fence,
 * a table delimiter row, front matter or a bare marker; one other character rules all out.
 */
const MARKERS_ONLY = /^[\s\-=*_+~`|:#>.)\d]*$/u;
function isLineBreak(code: number): boolean {
  return code === 0x0a || code === 0x0d;
}

function lineStartOf(source: string, offset: number): number {
  let start = offset;
  while (start > 0 && !isLineBreak(source.charCodeAt(start - 1))) start -= 1;
  return start;
}

function lineEndOf(source: string, offset: number): number {
  let end = offset;
  while (end < source.length && !isLineBreak(source.charCodeAt(end))) end += 1;
  return end;
}

/**
 * Whether `source` replaced `removed` with its text in `[start, end)` by an in-line edit: no
 * `EDIT_SYNTAX` added or removed, no `LINE_SYNTAX` on the line but a non-marker character, and
 * no `$` run of an earlier line looking ahead past it.
 */
export function isInlineEdit(source: string, start: number, end: number, removed: string) {
  if (EDIT_SYNTAX.test(removed) || EDIT_SYNTAX.test(source.slice(start, end))) return false;
  const lineStart = lineStartOf(source, start);
  const line = source.slice(lineStart, lineEndOf(source, end));
  return (
    !LINE_SYNTAX.test(line) &&
    !MARKERS_ONLY.test(line) &&
    !markdownLineInsideDollarLookahead(source, lineStart)
  );
}

/** `isInlineEdit` for the one region where `before` (at `at` in `source`) became `after`. */
export function isInlineTextEdit(before: string, after: string, source: string, at: number) {
  const shortest = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shortest && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix += 1;
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  )
    suffix += 1;
  return isInlineEdit(
    source,
    at + prefix,
    at + after.length - suffix,
    before.slice(prefix, before.length - suffix),
  );
}

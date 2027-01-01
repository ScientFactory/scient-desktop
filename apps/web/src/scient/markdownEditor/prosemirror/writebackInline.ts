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
 * The offset of the `|` opening the line at `lineStart` after up to three spaces, or -1. Neither
 * parser starts a container or a block on `|`, and with fewer than four spaces no indented code.
 */
function leadingPipe(source: string, lineStart: number): number {
  let at = lineStart;
  while (at - lineStart < 3 && source.charCodeAt(at) === 0x20) at += 1;
  return source.charCodeAt(at) === 0x7c ? at : -1;
}

/** The start of the line after the one holding `offset`, or -1 at the last line. */
function nextLineStart(source: string, offset: number): number {
  const end = lineEndOf(source, offset);
  if (end === source.length) return -1;
  return source.charCodeAt(end) === 0x0d && source.charCodeAt(end + 1) === 0x0a ? end + 2 : end + 1;
}

/** Where the body rows of a table starting at `start` begin (its third line), or -1. */
export function tableBodyStartOf(source: string, start: number): number {
  const delimiter = nextLineStart(source, start);
  return delimiter < 0 ? -1 : nextLineStart(source, delimiter);
}

/**
 * Whether `source` replaced `removed` with its text in `[start, end)` by an in-line edit: no
 * `EDIT_SYNTAX` added or removed, no `LINE_SYNTAX` on the line but a non-marker character, and
 * no `$` run of an earlier line looking ahead past it, unless the line is a `|`-led body row of
 * a top-level table whose body starts at `tableBody` (see `readsAsTableRowUnderDollar`).
 */
export function isInlineEdit(
  source: string,
  start: number,
  end: number,
  removed: string,
  tableBody = -1,
) {
  if (EDIT_SYNTAX.test(removed) || EDIT_SYNTAX.test(source.slice(start, end))) return false;
  const lineStart = lineStartOf(source, start);
  const line = source.slice(lineStart, lineEndOf(source, end));
  return (
    !LINE_SYNTAX.test(line) &&
    !MARKERS_ONLY.test(line) &&
    (!markdownLineInsideDollarLookahead(source, lineStart) ||
      readsAsTableRowUnderDollar(source, start, lineStart, tableBody))
  );
}

/**
 * A pending `$` lookahead reads later lines raw, for a run of its length; it ends where it did,
 * as the line holds no `$`. Meanwhile containers may start where they could not otherwise,
 * but none starts on `|`; and a top-level line is never lazy. So a body row led by `|`, edited
 * after it, reads as a row by itself in both texts, which the row's own proof covers.
 */
function readsAsTableRowUnderDollar(
  source: string,
  start: number,
  lineStart: number,
  tableBody: number,
): boolean {
  if (tableBody < 0 || lineStart < tableBody) return false;
  const pipe = leadingPipe(source, lineStart);
  return pipe >= 0 && pipe < start;
}

/**
 * Whether a top-level table's patched `source`, with `edits` only in its body rows and adding
 * or removing no `|`, reads alone as one table, each row by itself: every line is led by `|`, on
 * which neither parser starts anything else, and a `$` closes math only on its own line.
 */
export function readsAsPipeTable(
  source: string,
  edits: ReadonlyArray<{ readonly start: number; readonly end: number; readonly removed: string }>,
): boolean {
  const body = tableBodyStartOf(source, 0);
  if (body < 0) return false;
  for (const edit of edits) {
    if (edit.start < body || /[|\r\n]/u.test(edit.removed)) return false;
    if (/[|\r\n]/u.test(source.slice(edit.start, edit.end))) return false;
  }
  for (let line = 0; line >= 0; line = nextLineStart(source, line)) {
    if (leadingPipe(source, line) < 0) return false;
  }
  return true;
}

/** `isInlineEdit` for the one region where `before` (at `at` in `source`) became `after`. */
export function isInlineTextEdit(
  before: string,
  after: string,
  source: string,
  at: number,
  tableBody = -1,
) {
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
    tableBody,
  );
}

/**
 * Where a nested field's text (TeX, code, a caption) lies in the source, boundary by boundary.
 * Only an exact correspondence counts: an escape, entity or marker the field does not show gives
 * null, and callers keep the node-level position.
 */

import { sourceStringChange } from "@scientfactory/scient-document";

/** Offsets into a text; `anchor` after `head` is a backward selection. */
export interface SourceSelection {
  readonly anchor: number;
  readonly head: number;
}

/** A replacement of `start`…`end` in the source before a change. */
export interface SourcePatch {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/**
 * A selection in `text` after non-overlapping patches; text put right beside it stays out. Patches
 * are found by comparing texts, so `up/` put before "updated" can come as `/up` put inside it:
 * where the selected text can have stayed whole, it did, or typing would replace the new text.
 */
export function mapSourceSelection(
  text: string,
  { anchor, head }: SourceSelection,
  patches: ReadonlyArray<SourcePatch>,
): SourceSelection {
  const low = Math.min(anchor, head);
  const high = Math.max(anchor, head);
  const map = (offset: number, { start, end, replacement }: SourcePatch): number => {
    const change = replacement.length - (end - start);
    if (start > high) return 0;
    if (end < low) return change;
    const next = text.slice(0, start) + replacement + text.slice(end);
    if (next.startsWith(text.slice(0, high))) return 0;
    if (next.endsWith(text.slice(low))) return change;
    // An offset inside replaced text goes to its start.
    return offset >= end ? change : Math.min(0, start - offset);
  };
  const moved = (offset: number) =>
    patches.reduce((position, patch) => position + map(offset, patch), offset);
  return { anchor: moved(anchor), head: moved(head) };
}

/** A field's selection after its text changed from `before` to `after`. */
export function mapFieldSelection(
  before: string,
  after: string,
  selection: SourceSelection,
): SourceSelection {
  const { start, end, afterEnd } = sourceStringChange(before, after);
  return mapSourceSelection(before, selection, [
    { start, end, replacement: after.slice(start, afterEnd) },
  ]);
}

/**
 * Field text found verbatim in the source: `from`…`to` holds its `length` characters, `crlf` of
 * its LFs written there as CRLF. Positions map on request; nothing is kept per character.
 */
export interface FieldSpan {
  readonly from: number;
  readonly to: number;
  readonly length: number;
  readonly crlf: number;
}

/**
 * The text a field shows for `text`: textareas and the code editor keep line ends as LF only,
 * so text read from a CRLF document has each CRLF (or lone CR) as one LF there.
 */
export function fieldText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/**
 * The field's LF-only `value` written with the line ends of `original`, the text it edits: CRLF
 * when every line end there is CRLF. The document then reads back what the writer entered.
 */
export function withLineEndsOf(value: string, original: string): string {
  if (!original.includes("\r\n") || /(?<!\r)\n/.test(original)) return value;
  return value.replace(/\r?\n/g, "\r\n");
}

const isSpace = (character: string | undefined) =>
  character === " " || character === "\t" || character === "\n" || character === "\r";

const LF = 10;
const CR = 13;

/**
 * The span when `source` from `from` to `to` is exactly `text` (LF line ends; a source CRLF
 * stands for one LF). Null otherwise. No allocation: a native compare for verbatim text, else
 * one pass over the characters.
 */
export function alignFieldText(
  source: string,
  from: number,
  to: number,
  text: string,
): FieldSpan | null {
  const length = text.length;
  if (to - from === length)
    return source.startsWith(text, from) ? { from, to, length, crlf: 0 } : null;
  // Longer only by CRLFs, which an LF-only field text cannot hold itself.
  if (to - from < length || text.indexOf("\r") !== -1) return null;
  let at = from;
  let crlf = 0;
  for (let index = 0; index < length; index += 1) {
    if (at >= to) return null;
    const character = text.charCodeAt(index);
    const written = source.charCodeAt(at);
    if (written === character) at += 1;
    else if (character === LF && written === CR && source.charCodeAt(at + 1) === LF) {
      at += 2;
      crlf += 1;
    } else return null;
  }
  return at === to ? { from, to, length, crlf } : null;
}

/** The source offset of field offset `offset` (clamped to the field). */
export function sourceOffsetForFieldOffset(
  source: string,
  span: FieldSpan,
  offset: number,
): number {
  const field = Math.max(0, Math.min(offset, span.length));
  if (span.crlf === 0) return span.from + field;
  // Each CRLF before the offset adds its CR; after the span's last one nothing is searched.
  let shift = 0;
  let crlf = source.indexOf("\r\n", span.from);
  while (crlf !== -1 && crlf < span.to && crlf - span.from - shift < field) {
    shift += 1;
    if (shift === span.crlf) break;
    crlf = source.indexOf("\r\n", crlf + 2);
  }
  return span.from + field + shift;
}

/**
 * The field offset showing a source offset; offsets outside the field clamp to its ends, and
 * one between a CR and its LF is before that line end.
 */
export function fieldOffsetForSourceOffset(
  source: string,
  span: FieldSpan,
  sourceOffset: number,
): number {
  if (sourceOffset <= span.from) return 0;
  if (sourceOffset >= span.to) return span.length;
  if (span.crlf === 0) return sourceOffset - span.from;
  let shift = 0;
  let crlf = source.indexOf("\r\n", span.from);
  while (crlf !== -1 && crlf < sourceOffset) {
    if (crlf + 1 === sourceOffset) return crlf - span.from - shift;
    shift += 1;
    if (shift === span.crlf) break;
    crlf = source.indexOf("\r\n", crlf + 2);
  }
  return sourceOffset - span.from - shift;
}

const MATH_DELIMITERS: ReadonlyArray<readonly [open: string, close: string]> = [
  ["$$", "$$"],
  ["\\[", "\\]"],
  ["\\(", "\\)"],
  ["$", "$"],
];

/**
 * The span of an equation's field text, written at `from`…`to` of `source` (delimiters
 * included; trailing blank space allowed). Display TeX may sit on its own lines between them.
 */
export function mathFieldSpan(
  source: string,
  from: number,
  to: number,
  text: string,
): FieldSpan | null {
  let end = to;
  while (end > from && isSpace(source[end - 1])) end -= 1;
  for (const [open, close] of MATH_DELIMITERS) {
    if (end - from < open.length + close.length) continue;
    if (!source.startsWith(open, from) || !source.startsWith(close, end - close.length)) continue;
    const innerFrom = from + open.length;
    const innerTo = end - close.length;
    const exact = alignFieldText(source, innerFrom, innerTo, text);
    if (exact) return exact;
    // Display TeX on its own lines: `$$\nx\n$$` shows `x`.
    let trimmedFrom = innerFrom;
    let trimmedTo = innerTo;
    while (trimmedFrom < trimmedTo && isSpace(source[trimmedFrom])) trimmedFrom += 1;
    while (trimmedTo > trimmedFrom && isSpace(source[trimmedTo - 1])) trimmedTo -= 1;
    if (trimmedFrom === innerFrom && trimmedTo === innerTo) return null;
    return alignFieldText(source, trimmedFrom, trimmedTo, text);
  }
  return null;
}

const TITLE_OPENERS: Readonly<Record<string, string>> = { '"': '"', "'": "'", ")": "(" };

/**
 * The span of an image caption (its title) in the inline image written at `from`…`to`:
 * `![alt](src "title")`, with `'…'` or `(…)` quotes too. A reference image, a title with an
 * escape or an entity, or anything else that is not the caption verbatim gives null.
 */
export function captionFieldSpan(
  source: string,
  from: number,
  to: number,
  text: string,
): FieldSpan | null {
  let end = to;
  while (end > from && isSpace(source[end - 1])) end -= 1;
  if (source[end - 1] !== ")") return null;
  let close = end - 2;
  while (close > from && isSpace(source[close])) close -= 1;
  const open = TITLE_OPENERS[source[close] ?? ""];
  if (open === undefined) return null;
  // The source may write each of the caption's line ends as CRLF.
  let lineEnds = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) lineEnds += 1;
  for (const length of lineEnds === 0 ? [text.length] : [text.length, text.length + lineEnds]) {
    const start = close - length;
    if (start - 2 <= from || source[start - 1] !== open || !isSpace(source[start - 2])) continue;
    const span = alignFieldText(source, start, close, text);
    if (span) return span;
  }
  return null;
}

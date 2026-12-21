/**
 * Where a nested field's text (TeX, code, a caption) lies in the source, boundary by boundary.
 * Only an exact correspondence counts: an escape, entity or marker the field does not show gives
 * null, and callers keep the node-level position.
 */

export type SourceOffsets = ReadonlyArray<number>;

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

/**
 * Source offsets for field offsets 0…`text.length`, when `source` from `from` to `to` is exactly
 * `text` (a source CRLF standing for one LF). Null otherwise.
 */
export function alignFieldText(
  source: string,
  from: number,
  to: number,
  text: string,
): SourceOffsets | null {
  const offsets: number[] = [];
  let at = from;
  for (let index = 0; index < text.length; index += 1) {
    if (at >= to) return null;
    offsets.push(at);
    const character = text[index];
    if (source[at] === character) at += 1;
    else if (character === "\n" && source[at] === "\r" && source[at + 1] === "\n") at += 2;
    else return null;
  }
  if (at !== to) return null;
  offsets.push(at);
  return offsets;
}

const MATH_DELIMITERS: ReadonlyArray<readonly [open: string, close: string]> = [
  ["$$", "$$"],
  ["\\[", "\\]"],
  ["\\(", "\\)"],
  ["$", "$"],
];

/**
 * Offsets for an equation's field text, written at `from`…`to` of `source` (delimiters
 * included; trailing blank space allowed). Display TeX may sit on its own lines between them.
 */
export function mathFieldSourceOffsets(
  source: string,
  from: number,
  to: number,
  text: string,
): SourceOffsets | null {
  let end = to;
  while (end > from && isSpace(source[end - 1])) end -= 1;
  const written = source.slice(from, end);
  for (const [open, close] of MATH_DELIMITERS) {
    if (written.length < open.length + close.length) continue;
    if (!written.startsWith(open) || !written.endsWith(close)) continue;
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
 * Offsets for an image caption (its title) in the inline image written at `from`…`to`:
 * `![alt](src "title")`, with `'…'` or `(…)` quotes too. A reference image, a title with an
 * escape or an entity, or anything else that is not the caption verbatim gives null.
 */
export function captionFieldSourceOffsets(
  source: string,
  from: number,
  to: number,
  text: string,
): SourceOffsets | null {
  let end = to;
  while (end > from && isSpace(source[end - 1])) end -= 1;
  if (source[end - 1] !== ")") return null;
  let close = end - 2;
  while (close > from && isSpace(source[close])) close -= 1;
  const open = TITLE_OPENERS[source[close] ?? ""];
  if (open === undefined) return null;
  // The source may write each of the caption's line ends as CRLF.
  const lineEnds = text.split("\n").length - 1;
  for (const length of new Set([text.length, text.length + lineEnds])) {
    const start = close - length;
    if (start - 2 <= from || source[start - 1] !== open || !isSpace(source[start - 2])) continue;
    const offsets = alignFieldText(source, start, close, text);
    if (offsets) return offsets;
  }
  return null;
}

/** The field offset showing a source offset; offsets outside the field clamp to its ends. */
export function fieldOffsetForSourceOffset(offsets: SourceOffsets, sourceOffset: number): number {
  if (sourceOffset <= offsets[0]!) return 0;
  const last = offsets.length - 1;
  if (sourceOffset >= offsets[last]!) return last;
  // The last boundary at or before it: inside a CRLF, the caret is before the line end.
  let low = 0;
  let high = last;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (offsets[middle]! <= sourceOffset) low = middle;
    else high = middle - 1;
  }
  return low;
}

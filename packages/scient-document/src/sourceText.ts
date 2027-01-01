import { detachedSourceText } from "./detachedSourceText.ts";
import type { ExactSourcePatch } from "./sourceChange.ts";

/** Target piece size. Lookups scan at most one piece; edits rebuild only the index arrays. */
const PIECE_SIZE = 2048;
const MIN_PIECE_SIZE = PIECE_SIZE / 4;

export type SourceLineEnding = "\n" | "\r\n" | "\r";

/** One immutable piece and its counts, shared by every version that keeps it. */
interface Piece {
  readonly text: string;
  /** Line breaks: CRLF, lone CR and lone LF each count once. */
  readonly breaks: number;
  /** CRLF pairs, the only breaks that are longer than the normalized `\n`. */
  readonly crlf: number;
}

function pieceOf(piece: string): Piece {
  let breaks = 0;
  let crlf = 0;
  for (let index = 0; index < piece.length; index += 1) {
    const code = piece.charCodeAt(index);
    if (code === 10) breaks += 1;
    else if (code === 13) {
      breaks += 1;
      if (piece.charCodeAt(index + 1) === 10) {
        crlf += 1;
        index += 1;
      }
    }
  }
  // Pieces outlive the version they were cut from; keep only their own code units.
  return { text: detachedSourceText(piece), breaks, crlf };
}

/** Cut `text` into pieces, never between the CR and LF of one line break or inside a surrogate pair. */
function cut(text: string, pieces: Piece[]): void {
  let start = 0;
  while (text.length - start > PIECE_SIZE) {
    let end = start + PIECE_SIZE;
    const before = text.charCodeAt(end - 1);
    const after = text.charCodeAt(end);
    if ((before === 13 && after === 10) || (before >= 0xd800 && before <= 0xdbff)) end -= 1;
    pieces.push(pieceOf(text.slice(start, end)));
    start = end;
  }
  if (start < text.length) pieces.push(pieceOf(text.slice(start)));
}

/**
 * An immutable, indexed sequence of text pieces for one version of a
 * document's exact source. Versions share untouched pieces. It keeps the
 * original bytes (BOM, CRLF, lone CR, trailing whitespace) and answers line and
 * line-ending questions without rescanning the whole text.
 */
export class SourceText {
  private readonly pieces: readonly Piece[];
  /** Prefix sums, one longer than `pieces`. */
  private readonly lengths: Int32Array;
  private readonly breaks: Int32Array;
  private readonly crlfs: Int32Array;
  private flat: string | undefined;

  private constructor(pieces: readonly Piece[], flat?: string) {
    this.pieces = pieces;
    this.lengths = new Int32Array(pieces.length + 1);
    this.breaks = new Int32Array(pieces.length + 1);
    this.crlfs = new Int32Array(pieces.length + 1);
    for (let index = 0; index < pieces.length; index += 1) {
      const piece = pieces[index]!;
      this.lengths[index + 1] = this.lengths[index]! + piece.text.length;
      this.breaks[index + 1] = this.breaks[index]! + piece.breaks;
      this.crlfs[index + 1] = this.crlfs[index]! + piece.crlf;
    }
    this.flat = flat;
  }

  static from(source: string): SourceText {
    const pieces: Piece[] = [];
    cut(source, pieces);
    return new SourceText(pieces, source);
  }

  get length(): number {
    return this.lengths[this.pieces.length]!;
  }

  /** Number of lines; a text ending in a line break has an empty last line. */
  get lineCount(): number {
    return this.breaks[this.pieces.length]! + 1;
  }

  /** Length of the text with every CRLF counted as one `\n`, as editors with one line ending show it. */
  get normalizedLength(): number {
    return this.length - this.crlfs[this.pieces.length]!;
  }

  toString(): string {
    this.flat ??= this.pieces.map((piece) => piece.text).join("");
    return this.flat;
  }

  slice(start: number, end: number = this.length): string {
    if (this.flat !== undefined) return this.flat.slice(start, end);
    start = Math.max(0, Math.min(start, this.length));
    end = Math.max(start, Math.min(end, this.length));
    if (start === end) return "";
    let index = this.pieceAt(start);
    let text = "";
    while (index < this.pieces.length && this.lengths[index]! < end) {
      const pieceStart = this.lengths[index]!;
      const piece = this.pieces[index]!.text;
      text += piece.slice(
        Math.max(0, start - pieceStart),
        Math.min(piece.length, end - pieceStart),
      );
      index += 1;
    }
    return text;
  }

  /** The piece holding `offset`, by binary search over prefix sums. */
  private pieceAt(offset: number, sums: Int32Array = this.lengths): number {
    let low = 0;
    let high = this.pieces.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (sums[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return Math.max(0, low);
  }

  /** Source offset where line `line` (0-based) starts. */
  lineStart(line: number): number {
    if (line <= 0) return 0;
    const total = this.breaks[this.pieces.length]!;
    if (line > total) return this.length;
    // The piece containing the `line`th break.
    let low = 0;
    let high = this.pieces.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.breaks[middle + 1]! >= line) high = middle;
      else low = middle + 1;
    }
    let seen = this.breaks[low]!;
    const piece = this.pieces[low]!.text;
    const pieceStart = this.lengths[low]!;
    for (let index = 0; index < piece.length; index += 1) {
      const code = piece.charCodeAt(index);
      if (code === 13 && piece.charCodeAt(index + 1) === 10) {
        index += 1;
        seen += 1;
      } else if (code === 10 || code === 13) seen += 1;
      if (seen === line) return pieceStart + index + 1;
    }
    return this.length;
  }

  /** The 0-based line holding source offset `offset`. */
  lineOf(offset: number): number {
    offset = Math.max(0, Math.min(offset, this.length));
    const index = this.pieceAt(offset);
    let line = this.breaks[index]!;
    const piece = this.pieces[index]?.text ?? "";
    const until = offset - this.lengths[index]!;
    for (let position = 0; position < until; position += 1) {
      const code = piece.charCodeAt(position);
      if (code === 13 && piece.charCodeAt(position + 1) === 10) {
        if (position + 1 < until) {
          position += 1;
          line += 1;
        }
      } else if (code === 10 || code === 13) line += 1;
    }
    return line;
  }

  /** The line ending that ends line `line`, or "" for the last line. */
  lineEndingOf(line: number): SourceLineEnding | "" {
    if (line < 0 || line >= this.lineCount - 1) return "";
    const next = this.lineStart(line + 1);
    if (this.slice(next - 2, next) === "\r\n") return "\r\n";
    return this.slice(next - 1, next) === "\r" ? "\r" : "\n";
  }

  /**
   * The line ending a line break inserted on line `line` should use: that
   * line's own ending, else the previous line's, else the first in the file,
   * else `\n`.
   */
  insertionLineEnding(line: number): SourceLineEnding {
    const own = this.lineEndingOf(line);
    if (own !== "") return own;
    const previous = this.lineEndingOf(line - 1);
    if (previous !== "") return previous;
    const first = this.lineEndingOf(0);
    return first === "" ? "\n" : first;
  }

  /** The offset in the normalized text (each CRLF one `\n`) of source offset `offset`. */
  normalizedOffset(offset: number): number {
    offset = Math.max(0, Math.min(offset, this.length));
    const index = this.pieceAt(offset);
    let crlf = this.crlfs[index]!;
    const piece = this.pieces[index]?.text ?? "";
    const until = offset - this.lengths[index]!;
    for (let position = 0; position + 1 < until; position += 1) {
      if (piece.charCodeAt(position) === 13 && piece.charCodeAt(position + 1) === 10) {
        crlf += 1;
        position += 1;
      }
    }
    return offset - crlf;
  }

  /** The source offset of normalized offset `offset`; never between a CR and its LF. */
  sourceOffset(normalized: number): number {
    normalized = Math.max(0, Math.min(normalized, this.normalizedLength));
    let low = 0;
    let high = this.pieces.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.lengths[middle]! - this.crlfs[middle]! <= normalized) low = middle;
      else high = middle - 1;
    }
    let position = this.lengths[low]!;
    let remaining = normalized - (this.lengths[low]! - this.crlfs[low]!);
    const piece = this.pieces[low]?.text ?? "";
    for (let index = 0; index < piece.length && remaining > 0; index += 1) {
      if (piece.charCodeAt(index) === 13 && piece.charCodeAt(index + 1) === 10) {
        index += 1;
        position += 1;
      }
      position += 1;
      remaining -= 1;
    }
    return position;
  }

  /**
   * The next version after exact, ordered patches. Untouched pieces are
   * shared; only pieces a patch touches are rebuilt.
   */
  apply(patches: ReadonlyArray<ExactSourcePatch>, flat?: string): SourceText {
    if (patches.length === 0) return this;
    // Group consecutive patches by the pieces they touch and rebuild each group once.
    const pieces: Piece[] = [];
    const touched = new Set<number>();
    let index = 0;
    let cursor = 0;
    while (cursor < patches.length) {
      const first = this.pieceAt(patches[cursor]!.start);
      let last = this.pieceAt(Math.max(patches[cursor]!.start, patches[cursor]!.end - 1));
      let until = cursor + 1;
      while (until < patches.length && this.pieceAt(patches[until]!.start) <= last) {
        last = Math.max(
          last,
          this.pieceAt(Math.max(patches[until]!.start, patches[until]!.end - 1)),
        );
        until += 1;
      }
      for (; index < first; index += 1) pieces.push(this.pieces[index]!);
      const rangeStart = this.lengths[first]!;
      const original = this.pieces
        .slice(first, last + 1)
        .map((piece) => piece.text)
        .join("");
      let rebuilt = "";
      let position = 0;
      for (let patchIndex = cursor; patchIndex < until; patchIndex += 1) {
        const patch = patches[patchIndex]!;
        rebuilt += original.slice(position, patch.start - rangeStart) + patch.replacement;
        position = patch.end - rangeStart;
      }
      rebuilt += original.slice(position);
      const before = pieces.length;
      cut(rebuilt, pieces);
      // An emptied range still marks where its neighbours meet.
      if (pieces.length === before) touched.add(before);
      for (let added = before; added < pieces.length; added += 1) touched.add(added);
      index = Math.max(index, last + 1);
      cursor = until;
    }
    for (; index < this.pieces.length; index += 1) pieces.push(this.pieces[index]!);
    return new SourceText(rebalance(pieces, touched), flat);
  }
}
/**
 * Keep the index compact after an edit: join pieces an edit left too small
 * and repair a CR/LF or surrogate pair split across a piece edge. Only pieces
 * near an edit can need it, so untouched pieces are reused as they are.
 */
function rebalance(pieces: readonly Piece[], touched: ReadonlySet<number>): Piece[] {
  const result: Piece[] = [];
  let index = 0;
  while (index < pieces.length) {
    if (!touched.has(index)) {
      result.push(pieces[index]!);
      index += 1;
      continue;
    }
    // Gather the touched run plus one neighbour each side, rebuild it once.
    let text = "";
    if (result.length > 0 && result.at(-1)!.text.length < MIN_PIECE_SIZE) text = result.pop()!.text;
    else if (result.length > 0 && splitsPair(result.at(-1)!.text, pieces[index]!.text))
      text = result.pop()!.text;
    while (index < pieces.length && touched.has(index)) {
      text += pieces[index]!.text;
      index += 1;
    }
    if (
      index < pieces.length &&
      (pieces[index]!.text.length < MIN_PIECE_SIZE || splitsPair(text, pieces[index]!.text))
    ) {
      text += pieces[index]!.text;
      index += 1;
    }
    cut(text, result);
  }
  return result;
}

function splitsPair(left: string, right: string): boolean {
  if (left.length === 0 || right.length === 0) return false;
  const last = left.charCodeAt(left.length - 1);
  const next = right.charCodeAt(0);
  return (
    (last === 13 && next === 10) ||
    (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff)
  );
}

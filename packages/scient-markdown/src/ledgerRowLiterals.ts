/**
 * Literal ranges (link resources, code, autolinks, tags) of a candidate table row's inline
 * parse: the patched table rejects math starting in one. Read exactly up to the first `<`,
 * label `]`, footnote call or autolink literal; past it every possible range is assumed.
 */

/** Whether math starting at an offset would start inside a literal range. */
export type RowLiteral = "plain" | "literal" | "maybe";

export interface RowLiterals {
  readonly classify: (offset: number) => RowLiteral;
}

const BACKSLASH = 0x5c;
const BACKTICK = 0x60;
const DOLLAR = 0x24;
const LEFT_BRACKET = 0x5b;
const RIGHT_BRACKET = 0x5d;
const LEFT_PAREN = 0x28;
const RIGHT_PAREN = 0x29;
const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const CARET = 0x5e;
const AUTOLINK_LITERAL_STARTS = ["www.", "http://", "https://", "mailto:", "xmpp:"];

function isAsciiPunctuation(code: number): boolean {
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  );
}

function startsAutolinkLiteral(source: string, index: number): boolean {
  const code = source.charCodeAt(index) | 0x20;
  if (code !== 0x77 && code !== 0x68 && code !== 0x6d && code !== 0x78) return false;
  return AUTOLINK_LITERAL_STARTS.some(
    (start) => source.slice(index, index + start.length).toLowerCase() === start,
  );
}

/** Maximal runs of one character on the line, by length, in order. */
class Runs {
  private readonly byLength = new Map<number, number[]>();
  readonly starts: number[] = [];
  readonly ends: number[] = [];

  add(start: number, end: number): void {
    this.starts.push(start);
    this.ends.push(end);
    let list = this.byLength.get(end - start);
    if (!list) this.byLength.set(end - start, (list = []));
    list.push(start);
  }

  /** End of the first run of exactly `length` that starts at or after `from`, or -1. */
  closeAfter(from: number, length: number): number {
    const list = this.byLength.get(length);
    if (!list) return -1;
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle]! < from) low = middle + 1;
      else high = middle;
    }
    return low < list.length ? list[low]! + length : -1;
  }
}

/** Ranges sorted by start with the furthest end so far: does one hold an offset? */
class Ranges {
  private readonly pairs: Array<readonly [number, number]> = [];
  private starts: number[] = [];
  private reach: number[] = [];

  add(start: number, end: number): void {
    if (end > start) this.pairs.push([start, end]);
  }

  seal(): this {
    this.pairs.sort((a, b) => a[0] - b[0]);
    this.starts = this.pairs.map(([start]) => start);
    let furthest = -1;
    this.reach = this.pairs.map(([, end]) => (furthest = Math.max(furthest, end)));
    return this;
  }

  /** Same test as the table extension: a range starting at or before it ends after it. */
  holds(offset: number): boolean {
    let low = 0;
    let high = this.starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.starts[middle]! <= offset) low = middle + 1;
      else high = middle;
    }
    return low > 0 && this.reach[low - 1]! > offset;
  }
}

/** Reads the line exactly; returns where it stopped, with the code spans before that. */
function readExactly(
  source: string,
  lineStart: number,
  lineEnd: number,
  ticks: Runs,
  dollars: Runs,
  code: Ranges,
): number {
  let labelOpen = false;
  let index = lineStart;
  while (index < lineEnd) {
    const char = source.charCodeAt(index);
    if (char === BACKSLASH) {
      index += index + 1 < lineEnd && isAsciiPunctuation(source.charCodeAt(index + 1)) ? 2 : 1;
    } else if (char === BACKTICK || char === DOLLAR) {
      // Code and math take the next run of exactly their length and have no escapes. A run
      // can start after an escaped first character, so measure it from here.
      let end = index + 1;
      while (end < lineEnd && source.charCodeAt(end) === char) end += 1;
      const close = (char === BACKTICK ? ticks : dollars).closeAfter(end, end - index);
      if (close >= 0 && char === BACKTICK) code.add(index, close);
      index = close >= 0 ? close : end;
    } else if (char === LEFT_BRACKET) {
      // A footnote call depends on its definition.
      if (source.charCodeAt(index + 1) === CARET) return index;
      labelOpen = true;
      index += 1;
    } else if (char === RIGHT_BRACKET) {
      // Without a label start, `]` is text; with one, links and references may follow.
      if (labelOpen) return index;
      index += 1;
    } else if (char === LESS_THAN || startsAutolinkLiteral(source, index)) {
      return index;
    } else {
      index += 1;
    }
  }
  return lineEnd;
}

/** Every literal range that could start at or after `from`. */
function possibleRanges(
  source: string,
  from: number,
  lineEnd: number,
  ticks: Runs,
  ranges: Ranges,
): void {
  // Code opens at a backtick run, or after an escaped first backtick, and closes at the next
  // run of the same length.
  for (let run = 0; run < ticks.starts.length; run += 1) {
    const start = ticks.starts[run]!;
    const end = ticks.ends[run]!;
    if (start < from) continue;
    ranges.add(start, ticks.closeAfter(end, end - start));
    if (end - start > 1 && source.charCodeAt(start - 1) === BACKSLASH) {
      ranges.add(start + 1, ticks.closeAfter(end, end - start - 1));
    }
  }
  // A resource opens after some `](` and closes at a `)`; autolinks and tags span `<` to `>`.
  let resource = -1;
  let lastParen = -1;
  let firstAngle = -1;
  let lastAngle = -1;
  for (let index = from; index < lineEnd; index += 1) {
    const char = source.charCodeAt(index);
    if (char === RIGHT_BRACKET && resource < 0 && source.charCodeAt(index + 1) === LEFT_PAREN) {
      resource = index + 1;
    } else if (char === RIGHT_PAREN) lastParen = index;
    else if (char === LESS_THAN && firstAngle < 0) firstAngle = index;
    else if (char === GREATER_THAN) lastAngle = index;
  }
  if (resource >= 0) ranges.add(resource, lastParen + 1);
  if (firstAngle >= 0) ranges.add(firstAngle, lastAngle + 1);
}

export function rowLiteralsOf(source: string, lineStart: number, lineEnd: number): RowLiterals {
  const ticks = new Runs();
  const dollars = new Runs();
  for (let index = lineStart; index < lineEnd;) {
    const char = source.charCodeAt(index);
    if (char !== BACKTICK && char !== DOLLAR) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < lineEnd && source.charCodeAt(end) === char) end += 1;
    (char === BACKTICK ? ticks : dollars).add(index, end);
    index = end;
  }
  const code = new Ranges();
  const exactEnd = readExactly(source, lineStart, lineEnd, ticks, dollars, code);
  code.seal();
  const possible = new Ranges();
  if (exactEnd < lineEnd) possibleRanges(source, exactEnd, lineEnd, ticks, possible);
  possible.seal();
  return {
    classify(offset) {
      if (offset < exactEnd) return code.holds(offset) ? "literal" : "plain";
      return possible.holds(offset) ? "maybe" : "plain";
    },
  };
}

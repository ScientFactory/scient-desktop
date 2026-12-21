import type { DocumentReconcileContext, DocumentSourcePatch } from "@scientfactory/scient-document";
import type { Nodes } from "mdast";

import {
  applyMarkdownSourcePatches,
  assembleMarkdownSourceLedger,
  parseMarkdownRoot,
  rawBlocksFromRoot,
  type MarkdownSourcePatch,
} from "./sourceLedger.ts";
import { type DollarRuns, dollarRuns, followDollarRow, lineEndOf } from "./ledgerWindow.ts";

/** Whole-document parses stay within the sizes this merge has always parsed in full. */
const MAX_FULL_SOURCE_LENGTH = 256_000;
const MAX_FULL_BLOCKS = 2_000;
/**
 * UTF-16 units parsed in windows around the changes, summed over one merge. Work is
 * bounded by input sizes, never wall-clock time, so the outcome is deterministic.
 */
const MAX_WINDOW_PARSE = 64 * 1024;
/** Proven cut points of context on each side of a change, doubled while a hunk could slide. */
const MAX_CONTEXT_CUTS = 8;

/**
 * @internal Work done by every merge so far: lines read by the cut scanner and characters
 * parsed. Tests reset it to prove the work is linear and bounded.
 */
export const reconciliationWork = { scannedLines: 0, parsedCharacters: 0 };

export interface MarkdownReconciliation {
  readonly source: string;
  /** Changes from the local draft to the combined draft, in UTF-16 offsets. */
  readonly patches: readonly MarkdownSourcePatch[];
}

/** One side's change, as simultaneous replacements of base ranges. */
interface Region {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/** A replaced run of top-level blocks, in base UTF-16 offsets at block boundaries. */
interface Hunk {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
  /** Keys of the top-level blocks `replacement` parsed into on the side that wrote it. */
  readonly inserted: readonly string[];
  /** Keys of the base blocks it replaces. */
  readonly removed: readonly string[];
}

/** Block-index hunk: base blocks [start, end) become `inserted`. */
export interface MarkdownBlockHunk {
  readonly start: number;
  readonly end: number;
  readonly inserted: readonly string[];
}

/** A base range paired with the same text's range in one side, both cut at proven fresh lines. */
interface Window {
  readonly start: number;
  readonly end: number;
  readonly sideStart: number;
  readonly sideEnd: number;
}

/** The merge is provably unsafe: keep the explicit conflict. */
const CONFLICT = "conflict";
/** Nothing proves the merge safe within the bounds; a full parse may still decide. */
const UNPROVEN = "unproven";
type Outcome = MarkdownReconciliation | typeof CONFLICT | typeof UNPROVEN;

const noProof = new Error("No safe Markdown merge boundary within the parse budget.");
/** A changed run reached a window edge; more context may prove it. */
const needsContext = new Error("Markdown merge needs more context.");

/** Blocks are identified by their source without trailing trivia. */
const sourceIdentity = (token: string) => token.trimEnd();

/**
 * Only unique, uncrossed matches anchor a run. Widen changes to include ambiguous copies.
 * A matched block still needs replacing if its trailing whitespace or syntax changed.
 */
export function markdownBlockHunks(
  before: readonly string[],
  after: readonly string[],
  identity: (token: string) => string = sourceIdentity,
): MarkdownBlockHunk[] {
  const beforeKeys = before.map(identity);
  const afterKeys = after.map(identity);
  const counts = new Map<string, { before: number; after: number; afterIndex: number }>();
  for (const key of beforeKeys) {
    const count = counts.get(key);
    if (count) count.before += 1;
    else counts.set(key, { before: 1, after: 0, afterIndex: -1 });
  }
  afterKeys.forEach((key, index) => {
    const count = counts.get(key);
    if (!count) return;
    count.after += 1;
    count.afterIndex = index;
  });
  const pairs: Array<readonly [number, number]> = [];
  beforeKeys.forEach((key, index) => {
    const count = counts.get(key)!;
    if (count.before === 1 && count.after === 1) pairs.push([index, count.afterIndex]);
  });
  const followingMin = Array.from<number>({ length: pairs.length + 1 });
  followingMin[pairs.length] = Number.POSITIVE_INFINITY;
  for (let index = pairs.length - 1; index >= 0; index--)
    followingMin[index] = Math.min(pairs[index]![1], followingMin[index + 1]!);
  const anchors: Array<readonly [number, number]> = [];
  let previousMax = -1;
  pairs.forEach((pair, index) => {
    if (pair[1] > previousMax && pair[1] < followingMin[index + 1]!) anchors.push(pair);
    previousMax = Math.max(previousMax, pair[1]);
  });

  const hunks: MarkdownBlockHunk[] = [];
  const positional = (from: number, to: number, afterFrom: number) => {
    for (let index = from; index < to; index++) {
      const replacement = after[afterFrom + index - from]!;
      if (before[index] !== replacement)
        hunks.push({ start: index, end: index + 1, inserted: [replacement] });
    }
  };
  let beforeAt = 0;
  let afterAt = 0;
  for (const [anchor, partner] of [...anchors, [before.length, after.length] as const]) {
    let start = beforeAt;
    let afterStart = afterAt;
    while (start < anchor && afterStart < partner && beforeKeys[start] === afterKeys[afterStart]) {
      start++;
      afterStart++;
    }
    let end = anchor;
    let afterEnd = partner;
    while (
      end > start &&
      afterEnd > afterStart &&
      beforeKeys[end - 1] === afterKeys[afterEnd - 1]
    ) {
      end--;
      afterEnd--;
    }
    if (start < end || afterStart < afterEnd) {
      const inside = new Set([
        ...beforeKeys.slice(start, end),
        ...afterKeys.slice(afterStart, afterEnd),
      ]);
      while (start > beforeAt && inside.has(beforeKeys[start - 1]!)) {
        start--;
        afterStart--;
      }
      while (end < anchor && inside.has(beforeKeys[end]!)) {
        end++;
        afterEnd++;
      }
      positional(beforeAt, start, afterAt);
      hunks.push({ start, end, inserted: after.slice(afterStart, afterEnd) });
      positional(end, anchor, afterEnd);
    } else {
      positional(beforeAt, anchor, afterAt);
    }
    if (anchor < before.length) positional(anchor, anchor + 1, partner);
    beforeAt = anchor + 1;
    afterAt = partner + 1;
  }
  return hunks;
}

function overlaps(a: Hunk, b: Hunk): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  if (a.start === a.end) {
    return (
      (a.start > b.start && a.start < b.end) ||
      (b.replacement === "" && a.start >= b.start && a.start <= b.end)
    );
  }
  if (b.start === b.end) return overlaps(b, a);
  return a.start < b.end && b.start < a.end;
}

type Leaf = "none" | "fence" | "comment" | "frontMatter";

const HTML_RAW_START = /^<(?:script|pre|style|textarea)(?:[\s>]|$)|^<\?|^<![A-Za-z]|^<!\[CDATA\[/iu;
const DIRECTION_TAG = /<\/?div/iu;

/**
 * Restart at column zero after a blank line only when no open block can consume the
 * next line. Reject ambiguous boundaries such as indented fences and raw HTML.
 */
class CutScanner {
  private position: number;
  private leaf: Leaf = "none";
  private fenceChar = "";
  private fenceSize = 0;
  private previousBlank = true;
  private direction = false;
  private directionClosing = false;
  private firstLine: boolean;
  private failed = false;

  private readonly text: string;
  private readonly dollars: DollarRuns;
  private readonly reached: Uint8Array;
  private run = 0;
  /** Last offset still read while a `$` lookahead from an earlier line is pending. */
  private pendingUntil = -1;

  constructor(text: string, start: number, dollars: DollarRuns) {
    this.text = text;
    this.dollars = dollars;
    this.reached = new Uint8Array(dollars.starts.length + 1);
    this.position = start;
    this.firstLine = start === 0;
  }

  get offset(): number {
    return this.position;
  }

  get done(): boolean {
    return this.position >= this.text.length;
  }

  /** Whether the current line start is a proven fresh cut. */
  get atCut(): boolean {
    if (this.failed) throw noProof;
    if (this.position >= this.text.length) return true;
    if (this.leaf !== "none" || this.direction || !this.previousBlank || this.firstLine)
      return false;
    if (this.position <= this.pendingUntil) return false;
    const code = this.text.charCodeAt(this.position);
    // Space, tab, line breaks, quote markers, `-`/`+` (list items, front matter) and BOM.
    if (
      code === 0x20 ||
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      code === 0x3e ||
      code === 0x2d ||
      code === 0x2b ||
      code === 0xfeff
    )
      return false;
    if (code === 0x2a || (code >= 0x30 && code <= 0x39)) {
      // A bullet or ordered list item could continue the list above it.
      const head = this.text.slice(this.position, this.position + 12);
      return !/^(?:\*|\d{1,9}[.)])(?:[ \t\r\n]|$)/u.test(head);
    }
    return true;
  }

  /** Consume the current line. */
  next(): void {
    if (this.failed) throw noProof;
    reconciliationWork.scannedLines += 1;
    const text = this.text;
    let end = text.indexOf("\n", this.position);
    if (end < 0) end = text.length;
    let contentEnd = end;
    if (contentEnd > this.position && text.charCodeAt(contentEnd - 1) === 0x0d) contentEnd -= 1;
    let line = text.slice(this.position, contentEnd);
    if (this.firstLine && line.startsWith("\uFEFF")) line = line.slice(1);
    // A lone carriage return is a line ending to the parser; this scanner reads only \n.
    if (line.includes("\r")) this.fail();
    const leafBefore = this.leaf;
    const pending = this.position <= this.pendingUntil;
    this.consume(line, pending);
    this.dollarLookahead(contentEnd, leafBefore);
    this.firstLine = false;
    this.position = end < text.length ? end + 1 : text.length;
  }

  private fail(): never {
    this.failed = true;
    throw noProof;
  }

  /**
   * A row read outside a fence, math, comment or front matter may leave a `$` lookahead
   * pending (`followDollarRow`, shared with the parser); a math fence line starts none.
   */
  private dollarLookahead(lineEnd: number, leafBefore: Leaf): void {
    const { starts } = this.dollars;
    let first = this.run;
    while (first < starts.length && starts[first]! < this.position) first++;
    let last = first;
    while (last < starts.length && starts[last]! < lineEnd) last++;
    this.run = last;
    const mathFence = leafBefore === "none" && this.leaf === "fence" && this.fenceChar === "$";
    if (first === last || leafBefore !== "none" || mathFence) return;
    const text = this.text;
    const close = followDollarRow(
      text,
      this.dollars,
      this.reached,
      first,
      last,
      this.position,
      lineEnd,
    );
    if (close === starts.length) this.pendingUntil = text.length;
    else if (close >= 0 && starts[close]! > this.pendingUntil)
      this.pendingUntil = lineEndOf(text, starts[close]!);
  }

  private consume(line: string, pending: boolean): void {
    // A pending lookahead can change how these lines read; the scanner does not model that.
    if (pending && this.leaf === "none" && /^ {0,3}(?:`{3}|~{3}|\$\$|<!--)|<\/?div/iu.test(line))
      this.fail();
    const blank = /^[ \t]*$/u.test(line);
    if (this.leaf === "fence") {
      if (closesFence(line, this.fenceChar, this.fenceSize)) this.leaf = "none";
    } else if (this.leaf === "comment") {
      if (line.includes("-->")) this.leaf = "none";
    } else if (this.leaf === "frontMatter") {
      if (line === this.fenceChar.repeat(3)) this.leaf = "none";
      else if (line.startsWith(this.fenceChar.repeat(3))) this.fail();
    } else {
      this.open(line);
    }
    this.previousBlank = blank;
  }

  private open(line: string): void {
    if (this.firstLine && /^(?:-{3}|\+{3})/u.test(line)) {
      if (line !== "---" && line !== "+++") this.fail();
      this.leaf = "frontMatter";
      this.fenceChar = line[0]!;
      return;
    }
    if (this.directionClosing) {
      this.directionClosing = false;
      if (/^[ \t]*$/u.test(line)) this.direction = false;
    }
    if (DIRECTION_TAG.test(line)) {
      if (this.direction && line.trim() === "</div>" && this.previousBlank)
        this.directionClosing = true;
      else if (/<div/iu.test(line)) this.direction = true;
    }
    let indent = 0;
    while (indent < line.length && line[indent] === " ") indent++;
    // A tab before the marker puts it at column 4 or later: indented code or nested content.
    if (line[indent] === "\t" || indent >= 4) return;
    const rest = line.slice(indent);
    const marker = rest[0];
    if (marker === "`" || marker === "~" || marker === "$") {
      let size = 0;
      while (rest[size] === marker) size++;
      if (size < (marker === "$" ? 2 : 3)) return;
      const info = rest.slice(size);
      // Backtick and dollar openers cannot carry their own character after the sequence.
      if ((marker === "`" || marker === "$") && info.includes(marker)) return;
      if (indent > 0 || !this.previousBlank) this.fail();
      this.leaf = "fence";
      this.fenceChar = marker;
      this.fenceSize = size;
      return;
    }
    if (marker !== "<") return;
    if (rest.startsWith("<!--")) {
      const after = rest.slice(4);
      if (after.startsWith(">") || after.startsWith("->")) this.fail();
      if (after.includes("-->")) return;
      if (indent > 0 || !this.previousBlank) this.fail();
      this.leaf = "comment";
      return;
    }
    if (HTML_RAW_START.test(rest)) this.fail();
  }

  /** Close the document: a `</div>` line followed by its end still closes the region. */
  finish(): void {
    if (this.directionClosing) {
      this.directionClosing = false;
      this.direction = false;
    }
  }
}

/** Every proven fresh cut of `text`, up to the first line the scanner cannot prove. For tests. */
export function markdownProvenCuts(text: string): number[] {
  const cuts: number[] = [0];
  const scan = new CutScanner(text, 0, dollarRuns(text));
  try {
    while (!scan.done) {
      scan.next();
      if (scan.done) scan.finish();
      if (scan.atCut) cuts.push(scan.offset);
    }
  } catch (error) {
    if (error !== noProof && error !== needsContext) throw error;
  }
  return cuts;
}

function closesFence(line: string, char: string, size: number): boolean {
  let indent = 0;
  while (indent < line.length && line[indent] === " ") indent++;
  if (indent > 3) return false;
  let run = 0;
  while (line[indent + run] === char) run++;
  return run >= size && /^[ \t]*$/u.test(line.slice(indent + run));
}

interface Parsed {
  readonly prefix: string;
  /**
   * One key per top-level block, for matching and verification: its kind, the shape of
   * its whole syntax tree relative to its start, and its exact source. Equal source alone
   * is not enough: text elsewhere can change how a block parses (a `$` run that the table
   * extension looks ahead from turns an empty list item into a paragraph).
   */
  readonly keys: readonly string[];
  /** Absolute offset of each block start, plus the end of the parsed range. */
  readonly starts: readonly number[];
  readonly context: string;
}

type Role = "base" | "local" | "disk" | "merged";

/** Window parses, charged against one merge's budget and reused when repeated. */
class Budget {
  private remaining: number;
  private readonly parsed = new Map<string, Parsed>();
  constructor(remaining: number) {
    this.remaining = remaining;
  }
  /** Text the remaining parses may still cover. */
  get left(): number {
    return this.remaining;
  }
  parse(role: Role, text: string, start: number, end: number): Parsed {
    const key = `${role}:${start}:${end}`;
    const known = this.parsed.get(key);
    if (known) return known;
    this.remaining -= end - start;
    if (this.remaining < 0) throw noProof;
    const result = parse(text, start, end);
    this.parsed.set(key, result);
    return result;
  }
}

/** Kinds and shapes never hold NUL, so the source is everything after the second one. */
const KEY_SEPARATOR = "\0";

function shapeOf(node: Nodes, origin: number): string {
  let shape = `${node.type}@${(node.position?.start.offset ?? -1) - origin}-${(node.position?.end.offset ?? -1) - origin}`;
  for (const [name, value] of Object.entries(node)) {
    if (name === "type" || name === "position" || name === "children" || name === "data") continue;
    if (name === "value") continue; // Determined by the exact source, compared separately.
    shape += `,${name}=${JSON.stringify(value)}`;
  }
  if ("children" in node) {
    shape += "(";
    for (const child of node.children) shape += `${shapeOf(child, origin)};`;
    shape += ")";
  }
  return shape;
}

const sourceOfKey = (key: string) =>
  key.slice(key.indexOf(KEY_SEPARATOR, key.indexOf(KEY_SEPARATOR) + 1) + 1);
/** Identity stays the source text alone, as conservative as matching has always been. */
const keyIdentity = (key: string) => sourceIdentity(sourceOfKey(key));

/** Parse `text.slice(start, end)` as the whole document would parse it there. */
function parse(text: string, start: number, end: number): Parsed {
  reconciliationWork.parsedCharacters += end - start;
  const source = start === 0 && end === text.length ? text : text.slice(start, end);
  // One parse gives both the parser's own ledger and the tree its block shapes come from.
  const atFileStart = start === 0;
  const root = parseMarkdownRoot(source, atFileStart);
  // mdast excludes exactly one leading BOM from its offsets; the ledger keeps it as prefix.
  const parserOffset = atFileStart && source.startsWith("\uFEFF") ? 1 : 0;
  const raw = rawBlocksFromRoot(
    root,
    source,
    parserOffset,
    0,
    source.length,
    (index, kind) => String(index) + kind,
  );
  if (!raw) throw noProof;
  const ledger = assembleMarkdownSourceLedger(source, raw);
  // A window after the document start begins at a block, so it owns no leading trivia.
  if (start > 0 && ledger.prefix !== "") throw noProof;
  const nodes = root.children;
  let next = 0;
  const keys = ledger.blocks.map((block) => {
    // Every top-level node starting inside the block (direction regions hold several).
    let shape = "";
    while (next < nodes.length) {
      const offset = (nodes[next]!.position?.start.offset ?? -1) + parserOffset;
      if (offset >= block.end) break;
      shape += shapeOf(nodes[next]!, block.start - parserOffset) + ";";
      next += 1;
    }
    return (
      block.kind + KEY_SEPARATOR + shape + KEY_SEPARATOR + source.slice(block.start, block.end)
    );
  });
  return {
    prefix: ledger.prefix,
    keys,
    starts: [...ledger.blocks.map((block) => start + block.start), end],
    context: JSON.stringify(ledger.contextSources),
  };
}

function sortedRegions(base: string, side: string, hint?: readonly DocumentSourcePatch[]) {
  if (hint) {
    try {
      if (applyMarkdownSourcePatches(base, hint) === side)
        return hint
          .filter((patch) => patch.end > patch.start || patch.replacement !== "")
          .map(({ start, end, replacement }) => ({ start, end, replacement }))
          .toSorted((a, b) => a.start - b.start || a.end - b.end);
    } catch {
      // A stale or invalid hint is ignored; the text comparison below is exact.
    }
  }
  const limit = Math.min(base.length, side.length);
  let start = 0;
  while (start < limit && base.charCodeAt(start) === side.charCodeAt(start)) start++;
  if (start === base.length && start === side.length) return [];
  let suffix = 0;
  while (
    suffix < limit - start &&
    base.charCodeAt(base.length - 1 - suffix) === side.charCodeAt(side.length - 1 - suffix)
  )
    suffix++;
  // Separate changed places stay separate: match whole lines inside the changed span with
  // the same anchored correspondence as blocks. The regions are exact either way; this only
  // keeps two distant edits from becoming one window that spans the text between them.
  let from = start;
  while (from > 0 && base.charCodeAt(from - 1) !== 0x0a) from--;
  let to = base.length - suffix;
  while (to < base.length && base.charCodeAt(to - 1) !== 0x0a) to++;
  const sideTo = to + side.length - base.length;
  const lines = (text: string, begin: number, finish: number) => {
    const result: string[] = [];
    for (let at = begin; at < finish;) {
      const next = text.indexOf("\n", at);
      const end = next < 0 || next >= finish ? finish : next + 1;
      result.push(text.slice(at, end));
      at = end;
    }
    return result;
  };
  const beforeLines = lines(base, from, to);
  const afterLines = lines(side, from, sideTo);
  const offsets = (items: readonly string[]) => {
    const result = [from];
    for (const item of items) result.push(result.at(-1)! + item.length);
    return result;
  };
  const beforeOffsets = offsets(beforeLines);
  return markdownBlockHunks(beforeLines, afterLines).map((hunk) => ({
    start: beforeOffsets[hunk.start]!,
    end: beforeOffsets[hunk.end]!,
    replacement: hunk.inserted.join(""),
  }));
}

const delta = (region: Region) => region.replacement.length - (region.end - region.start);

/**
 * Scan each text once. Enclose edits with matching safe boundaries and extra context.
 * Stop when the side windows would exceed the parse budget.
 */
function windowsFor(
  base: string,
  side: string,
  regions: readonly Region[] | readonly Hunk[],
  context: number,
  limit: number,
): Window[] {
  const windows: Window[] = [];
  const baseScan = new CutScanner(base, 0, dollarRuns(base));
  const sideScan = new CutScanner(side, 0, dollarRuns(side));
  const step = (scan: CutScanner) => {
    scan.next();
    if (scan.done) scan.finish();
  };
  /** The newest base cuts at or before the next region, at most `context + 1`. */
  const recent: number[] = [0];
  let offset = 0; // side offset minus base offset after the last window
  let covered = 0; // side text in finished windows
  let index = 0;
  while (index < regions.length) {
    const first = regions[index]!;
    while (!baseScan.done && baseScan.offset < first.start) {
      step(baseScan);
      if (baseScan.offset <= first.start && baseScan.atCut) {
        recent.push(baseScan.offset);
        if (recent.length > context + 1) recent.shift();
      }
    }
    // A base cut closes every `$` lookahead before it within text both sides share.
    const start = recent[0]!;
    const previous = windows.at(-1);
    let windowStart = start;
    let sideStart = start + offset;
    if (previous && start <= previous.end) {
      // Extend the previous window: the side scan continues from its end, and cuts are
      // only taken past every absorbed region, where `regionOffset` is exact.
      windows.pop();
      covered -= previous.sideEnd - previous.sideStart;
      windowStart = previous.start;
      sideStart = previous.sideStart;
    } else {
      // Shared text since the last window: the side reaches the same fresh cut.
      while (!sideScan.done && sideScan.offset < sideStart) step(sideScan);
      if (sideScan.offset !== sideStart || (sideStart > 0 && !sideScan.atCut)) throw noProof;
    }
    let regionOffset = offset + delta(first);
    let last = index;
    let cuts = 0;
    let end = -1;
    for (;;) {
      const sideAt = sideScan.offset;
      if (covered + sideAt - sideStart > limit) throw noProof;
      const baseAt = sideAt - regionOffset;
      const nextRegion = regions[last + 1];
      if (nextRegion && baseAt > nextRegion.start) {
        last += 1;
        regionOffset += delta(nextRegion);
        cuts = 0;
        continue;
      }
      if (sideAt >= regions[last]!.end + regionOffset && sideScan.atCut) {
        while (!baseScan.done && baseScan.offset < baseAt) step(baseScan);
        if (baseScan.offset === baseAt && baseScan.atCut) {
          if (baseAt === base.length || cuts === context) {
            end = baseAt;
            break;
          }
          cuts += 1;
        }
      }
      if (sideScan.done) throw noProof;
      step(sideScan);
    }
    windows.push({ start: windowStart, end, sideStart, sideEnd: end + regionOffset });
    covered += end + regionOffset - sideStart;
    recent.length = 0;
    recent.push(end);
    offset = regionOffset;
    index = last + 1;
  }
  return windows;
}

/**
 * One side's block hunks, sorted and disjoint. They must own its exact text changes: no
 * region touches a kept block's content, and both place each kept block at the same side
 * offset, so text matching never pairs a kept block with an identical passage elsewhere.
 */
function sideChanges(
  base: string,
  role: "local" | "disk",
  side: string,
  windows: readonly Window[],
  budget: Budget,
  regions: readonly Region[],
): readonly Hunk[] | typeof CONFLICT | typeof UNPROVEN {
  const hunks: Hunk[] = [];
  let region = 0;
  let regionShift = 0;
  let hunk = 0;
  let hunkShift = 0;
  /** The base block at `start` with `length` content characters is kept where it was. */
  const keptInPlace = (start: number, length: number) => {
    for (; hunk < hunks.length && hunks[hunk]!.end <= start; hunk++)
      hunkShift += delta(hunks[hunk]!);
    // An insertion at the block start precedes it.
    for (; region < regions.length && regions[region]!.end <= start; region++)
      regionShift += delta(regions[region]!);
    if (region < regions.length && regions[region]!.start < start + length) return false;
    return regionShift === hunkShift;
  };
  for (const window of windows) {
    const original = budget.parse("base", base, window.start, window.end);
    const changed = budget.parse(role, side, window.sideStart, window.sideEnd);
    if (original.prefix !== changed.prefix || original.context !== changed.context) return CONFLICT;
    const blockHunks = markdownBlockHunks(original.keys, changed.keys, keyIdentity);
    for (const hunk of blockHunks) {
      // A changed run that reaches a window edge might slide past it; widen the window.
      const atStart = hunk.start === 0 && window.start > 0;
      const atEnd = hunk.end === original.keys.length && window.end < base.length;
      if (atStart || atEnd) throw needsContext;
      hunks.push({
        start: original.starts[hunk.start]!,
        end: original.starts[hunk.end]!,
        replacement: hunk.inserted.map(sourceOfKey).join(""),
        inserted: hunk.inserted,
        removed: original.keys.slice(hunk.start, hunk.end),
      });
    }
    let covered = 0;
    for (const { start, end } of blockHunks) {
      for (let block = covered; block < start; block++)
        if (!keptInPlace(original.starts[block]!, keyIdentity(original.keys[block]!).length))
          return UNPROVEN;
      covered = Math.max(covered, end);
    }
    for (let block = covered; block < original.keys.length; block++)
      if (!keptInPlace(original.starts[block]!, keyIdentity(original.keys[block]!).length))
        return UNPROVEN;
  }
  return hunks;
}

/**
 * The exact change from local to merged inside one window, trimmed to the characters
 * that differ, without splitting a surrogate pair or a CRLF line ending of the local text.
 */
function trimmedPatch(
  local: string,
  localStart: number,
  localEnd: number,
  merged: string,
  mergedStart: number,
  mergedEnd: number,
): MarkdownSourcePatch | null {
  const limit = Math.min(localEnd - localStart, mergedEnd - mergedStart);
  let prefix = 0;
  while (
    prefix < limit &&
    local.charCodeAt(localStart + prefix) === merged.charCodeAt(mergedStart + prefix)
  )
    prefix++;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    local.charCodeAt(localEnd - 1 - suffix) === merged.charCodeAt(mergedEnd - 1 - suffix)
  )
    suffix++;
  const splits = (offset: number) => {
    const previous = local.charCodeAt(offset - 1);
    const current = local.charCodeAt(offset);
    return (
      (previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff) ||
      (previous === 0x0d && current === 0x0a)
    );
  };
  while (prefix > 0 && splits(localStart + prefix)) prefix--;
  while (suffix > 0 && splits(localEnd - suffix)) suffix--;
  const start = localStart + prefix;
  const end = localEnd - suffix;
  const replacement = merged.slice(mergedStart + prefix, mergedEnd - suffix);
  return start === end && replacement === "" ? null : { start, end, replacement };
}

/**
 * Calls `visit(x, y)` for every `y` in `others` that touches `x` in `hunks`: ranges that
 * overlap or share an end. Both lists are sorted and disjoint, so this is linear unless a
 * visit finds a conflict, which stops the sweep.
 */
function touching(
  hunks: readonly Hunk[],
  others: readonly Hunk[],
  visit: (hunk: Hunk, other: Hunk) => boolean,
): boolean {
  let first = 0;
  for (const hunk of hunks) {
    while (first < others.length && others[first]!.end < hunk.start) first++;
    for (let index = first; index < others.length && others[index]!.start <= hunk.end; index++)
      if (visit(hunk, others[index]!)) return true;
  }
  return false;
}

const sameHunk = (a: Hunk, b: Hunk) =>
  a.start === b.start && a.end === b.end && a.replacement === b.replacement;

/** Some non-empty hunk of the sorted, disjoint `hunks` has its `edge` at `at`. */
function changedEdgeAt(hunks: readonly Hunk[], edge: "start" | "end", at: number): boolean {
  let low = 0;
  let high = hunks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (hunks[middle]![edge] < at) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < hunks.length && hunks[index]![edge] === at; index++)
    if (hunks[index]!.start < hunks[index]!.end) return true;
  return false;
}

/**
 * An insertion at the edge of the other side's changed run is ambiguous when that run
 * changed both blocks around the insertion point (its order against them is a guess), or
 * when the run holds a block the insertion also holds: a widened run can contain the same
 * new paragraph, and taking both would duplicate it.
 */
function ambiguousInsertion(insertion: Hunk, other: Hunk, others: readonly Hunk[]): boolean {
  const at = insertion.start;
  if (insertion.end !== at || other.start === other.end) return false;
  if (other.start !== at && other.end !== at) return false;
  if (changedEdgeAt(others, "start", at) && changedEdgeAt(others, "end", at)) return true;
  const held = new Set([...other.removed, ...other.inserted].map(keyIdentity));
  return insertion.inserted.some((key) => held.has(keyIdentity(key)));
}

function merge(
  base: string,
  local: string,
  mine: readonly Hunk[],
  theirs: readonly Hunk[],
  budget: Budget,
  /** Extra cuts around each verification window, or null to verify the whole document. */
  context: number | null,
): Outcome {
  const shared = new Set<Hunk>();
  const clash = touching(theirs, mine, (external, own) => {
    if (sameHunk(own, external)) {
      shared.add(external);
      return false;
    }
    return (
      overlaps(own, external) ||
      ambiguousInsertion(external, own, mine) ||
      ambiguousInsertion(own, external, theirs)
    );
  });
  if (clash) return CONFLICT;
  // An insertion goes before a replacement that starts where it does.
  const combined = [...mine, ...theirs.filter((hunk) => !shared.has(hunk))];
  combined.sort((a, b) => a.start - b.start || a.end - b.end);
  const source = applyMarkdownSourcePatches(base, combined);
  if (source === local) return { source, patches: [] };

  // Joining independent changes must not turn a paragraph into a fence or list,
  // absorb an adjacent block, or otherwise change the chosen ownership: the merged
  // parse must give exactly the base blocks with each side's own blocks substituted.
  const windows =
    context === null
      ? [fullWindow(base, source)]
      : windowsFor(base, source, combined, context, budget.left);
  // A window parse that disagrees proves nothing about the whole document (a reference can
  // resolve against a definition one window holds and another lacks): a full parse decides.
  let hunk = 0;
  for (const window of windows) {
    const original = budget.parse("base", base, window.start, window.end);
    const parsed = budget.parse("merged", source, window.sideStart, window.sideEnd);
    if (original.prefix !== parsed.prefix || original.context !== parsed.context) return UNPROVEN;
    const expected: string[] = [];
    let block = 0;
    for (; hunk < combined.length && combined[hunk]!.end <= window.end; hunk++) {
      const { start, end, inserted } = combined[hunk]!;
      if (start < window.start) return UNPROVEN;
      const from = original.starts.indexOf(start, block);
      const to = original.starts.indexOf(end, Math.max(from, 0));
      if (from < 0 || to < 0) return UNPROVEN;
      expected.push(...original.keys.slice(block, from), ...inserted);
      block = to;
    }
    expected.push(...original.keys.slice(block));
    if (
      parsed.keys.length !== expected.length ||
      parsed.keys.some((key, index) => key !== expected[index])
    )
      return UNPROVEN;
  }
  if (hunk !== combined.length) return UNPROVEN;

  // Minimal exact patches, one per changed window: outside the merged windows the local
  // draft and the result are the same text. Patches need not follow block boundaries.
  const patches: MarkdownSourcePatch[] = [];
  let localOffset = 0;
  let mergedOffset = 0;
  let own = 0;
  hunk = 0;
  for (const window of windows) {
    const localBefore = localOffset;
    const mergedBefore = mergedOffset;
    for (; own < mine.length && mine[own]!.end <= window.end; own++)
      localOffset += delta(mine[own]!);
    for (; hunk < combined.length && combined[hunk]!.end <= window.end; hunk++)
      mergedOffset += delta(combined[hunk]!);
    const patch = trimmedPatch(
      local,
      window.start + localBefore,
      window.end + localOffset,
      source,
      window.start + mergedBefore,
      window.end + mergedOffset,
    );
    if (patch) patches.push(patch);
  }
  if (applyMarkdownSourcePatches(local, patches) !== source) throw noProof;
  return { source, patches };
}

function fullWindow(base: string, side: string): Window {
  return { start: 0, end: base.length, sideStart: 0, sideEnd: side.length };
}

function reconcileWithin(
  base: string,
  local: string,
  disk: string,
  localHint: readonly DocumentSourcePatch[] | undefined,
): Outcome {
  const localRegions = sortedRegions(base, local, localHint);
  const diskRegions = sortedRegions(base, disk);
  for (let context = 1; context <= MAX_CONTEXT_CUTS; context *= 2) {
    try {
      const budget = new Budget(MAX_WINDOW_PARSE);
      const localWindows = windowsFor(base, local, localRegions, context, budget.left);
      const mine = sideChanges(base, "local", local, localWindows, budget, localRegions);
      if (typeof mine === "string") return mine;
      const diskWindows = windowsFor(base, disk, diskRegions, context, budget.left);
      const theirs = sideChanges(base, "disk", disk, diskWindows, budget, diskRegions);
      if (typeof theirs === "string") return theirs;
      return merge(base, local, mine, theirs, budget, context);
    } catch (error) {
      if (error === needsContext) continue;
      if (error === noProof) return UNPROVEN;
      throw error;
    }
  }
  return UNPROVEN;
}

function reconcileWhole(
  base: string,
  local: string,
  disk: string,
  localHint: readonly DocumentSourcePatch[] | undefined,
): Outcome {
  if (Math.max(base.length, local.length, disk.length) > MAX_FULL_SOURCE_LENGTH) return UNPROVEN;
  const budget = new Budget(Number.POSITIVE_INFINITY);
  for (const [role, text] of [
    ["base", base],
    ["local", local],
    ["disk", disk],
  ] as const) {
    if (budget.parse(role, text, 0, text.length).keys.length > MAX_FULL_BLOCKS) return UNPROVEN;
  }
  const localRegions = sortedRegions(base, local, localHint);
  const mine = sideChanges(base, "local", local, [fullWindow(base, local)], budget, localRegions);
  if (typeof mine === "string") return mine;
  const diskRegions = sortedRegions(base, disk);
  const theirs = sideChanges(base, "disk", disk, [fullWindow(base, disk)], budget, diskRegions);
  if (typeof theirs === "string") return theirs;
  return merge(base, local, mine, theirs, budget, null);
}

/**
 * Merge whole blocks within proven boundaries. Fall back to a full parse for small files.
 * Accept local patches only if they reproduce the draft exactly. Return null on ambiguity.
 */
export function reconcileMarkdown(
  base: string,
  local: string,
  disk: string,
  context?: DocumentReconcileContext,
): MarkdownReconciliation | null {
  if (disk === base || disk === local) return { source: local, patches: [] };
  try {
    let hint: readonly DocumentSourcePatch[] | undefined;
    try {
      hint = context?.localPatches;
    } catch {
      hint = undefined;
    }
    const windowed = reconcileWithin(base, local, disk, hint);
    if (windowed === CONFLICT) return null;
    if (windowed !== UNPROVEN) return windowed;
    const whole = reconcileWhole(base, local, disk, hint);
    return whole === CONFLICT || whole === UNPROVEN ? null : whole;
  } catch {
    return null;
  }
}

import { parseMarkdownRoot, rawBlocksFromRoot, type MarkdownRawBlock } from "./ledgerParse.ts";
import { rowLiteralsOf, type RowLiterals } from "./ledgerRowLiterals.ts";
import type { MarkdownSourceBlock, MarkdownSourceLedger } from "./sourceLedger.ts";

/**
 * Incremental and chunked parses share the same restart rules. A piece must start
 * in the same parser state as if we had read the complete document up to that point.
 */

/** Start of the line holding `offset`. Scans back over that line only. */
export function lineStartOf(source: string, offset: number): number {
  let index = Math.min(Math.max(0, offset), source.length);
  while (index > 0) {
    const code = source.charCodeAt(index - 1);
    if (code === 10 || code === 13) break;
    index -= 1;
  }
  return index;
}

export function lineEndOf(source: string, offset: number): number {
  for (let index = offset; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    if (code === 10 || code === 13) return index;
  }
  return source.length;
}

export function isBlankRange(source: string, from: number, to: number): boolean {
  for (let index = from; index < to; index += 1) {
    const code = source.charCodeAt(index);
    if (code !== 32 && code !== 9) return false;
  }
  return true;
}

/** `offset` starts a line's content and the line before it is blank. */
function followsBlankLine(source: string, offset: number): boolean {
  const lineStart = lineStartOf(source, offset);
  if (lineStart === 0 || !isBlankRange(source, lineStart, offset)) return false;
  let previousEnd = lineStart - 1;
  if (source[previousEnd] === "\n" && previousEnd > 0 && source[previousEnd - 1] === "\r") {
    previousEnd -= 1;
  }
  const previousStart = lineStartOf(source, previousEnd);
  return isBlankRange(source, previousStart, previousEnd);
}

const CONTAINER_KINDS = new Set(["list", "blockquote", "footnoteDefinition"]);

function isIndentedCode(block: MarkdownSourceBlock): boolean {
  return block.kind === "code" && !/^ {0,3}(?:`{3}|~{3})/u.test(block.source);
}

/**
 * Indented code looks past blank lines, and a list, quote or footnote can close on the
 * next block’s first line. A blank line alone cannot prove a fresh start in those cases.
 * Callers separately check front matter and pending math lookahead.
 */
export function startsLikeFreshParse(
  source: string,
  start: number,
  previous: MarkdownSourceBlock | undefined,
): boolean {
  return (
    followsBlankLine(source, start) &&
    (previous === undefined || (!isIndentedCode(previous) && !CONTAINER_KINDS.has(previous.kind)))
  );
}

/**
 * The GFM table extension can scan past a row to find an equally long closing dollar
 * run. Conservatively exclude lines through the closing run or EOF from restart points.
 */
export interface DollarLookahead {
  readonly from: ReadonlyArray<number>;
  /** Running maximum of range ends, by range start order. */
  readonly reach: ReadonlyArray<number>;
}

/**
 * `$` runs of one text. The patched table checks a row's `$` run with upstream math text,
 * which reads past the line to the next run of the same length, or the end; later lines
 * read differently while it is pending. `next` is that run.
 */
export interface DollarRuns {
  readonly starts: readonly number[];
  /** Index of the next run of the same length, or -1. */
  readonly next: readonly number[];
}

export function dollarRuns(text: string): DollarRuns {
  const starts: number[] = [];
  const lengths: number[] = [];
  for (let index = text.indexOf("$"); index >= 0; index = text.indexOf("$", index)) {
    let end = index + 1;
    while (text.charCodeAt(end) === 0x24) end++;
    starts.push(index);
    lengths.push(end - index);
    index = end;
  }
  const next = new Array<number>(starts.length);
  const latest = new Map<number, number>();
  for (let index = starts.length - 1; index >= 0; index--) {
    next[index] = latest.get(lengths[index]!) ?? -1;
    latest.set(lengths[index]!, index);
  }
  return { starts, next };
}

/**
 * Follows the table's scan of a row's runs `[first, last)`, marking openers in `reached`
 * (one byte per run plus one). Math possibly starting in a literal follows both ways.
 * Returns the furthest pending successor: -1 for none, `runs.starts.length` for the end.
 */
export function followDollarRow(
  source: string,
  runs: DollarRuns,
  reached: Uint8Array,
  first: number,
  last: number,
  lineStart: number,
  lineEnd: number,
): number {
  let pending = -1;
  let row: RowLiterals | undefined;
  reached[first] = 1;
  for (let index = first; index < last; index += 1) {
    if (!reached[index]) continue;
    const close = runs.next[index]!;
    if (close >= 0 && close < last) {
      row ??= rowLiteralsOf(source, lineStart, lineEnd);
      const literal = row.classify(runs.starts[index]!);
      if (literal !== "plain") reached[index + 1] = 1;
      if (literal !== "literal") reached[close + 1] = 1;
      continue;
    }
    pending = Math.max(pending, close < 0 ? runs.starts.length : close);
    reached[index + 1] = 1;
  }
  return pending;
}

/**
 * A line of 0-3 spaces, two or more dollars and blanks opens math flow wherever it starts
 * a block or follows a paragraph, so no table row holds it. Elsewhere it is code, math or
 * HTML content, which no table reads either.
 */
function isMathFenceLine(source: string, run: number, lineStart: number, lineEnd: number) {
  if (run - lineStart > 3 || !isSpaces(source, lineStart, run)) return false;
  let end = run;
  while (source.charCodeAt(end) === 0x24) end += 1;
  return end - run >= 2 && isBlankRange(source, end, lineEnd);
}

function isSpaces(source: string, from: number, to: number): boolean {
  for (let index = from; index < to; index += 1) {
    if (source.charCodeAt(index) !== 32) return false;
  }
  return true;
}

/** One forward pass: line starts and ends of the `$` runs advance monotonically. */
export function dollarLookaheadOf(source: string): DollarLookahead {
  const runs = dollarRuns(source);
  const runStart = runs.starts;
  const runLineStart: number[] = [];
  const runLineEnd: number[] = [];
  let nextFeed = source.indexOf("\n");
  let nextReturn = source.indexOf("\r");
  const breakAtOrAfter = (from: number): number => {
    if (nextFeed >= 0 && nextFeed < from) nextFeed = source.indexOf("\n", from);
    if (nextReturn >= 0 && nextReturn < from) nextReturn = source.indexOf("\r", from);
    return Math.min(
      nextFeed < 0 ? source.length : nextFeed,
      nextReturn < 0 ? source.length : nextReturn,
    );
  };
  let lineStart = 0;
  let lineEnd = breakAtOrAfter(0);
  for (const index of runStart) {
    while (lineEnd < index) {
      lineStart = lineEnd + 1;
      lineEnd = breakAtOrAfter(lineStart);
    }
    runLineStart.push(lineStart);
    runLineEnd.push(lineEnd);
  }
  const from: number[] = [];
  const reach: number[] = [];
  const reached = new Uint8Array(runStart.length + 1);
  for (let first = 0; first < runStart.length;) {
    let last = first + 1;
    while (last < runStart.length && runLineStart[last] === runLineStart[first]) last += 1;
    const lineStart = runLineStart[first]!;
    const lineEnd = runLineEnd[first]!;
    // A math fence line holds one run and starts no check: no table reads it.
    if (!isMathFenceLine(source, runStart[first]!, lineStart, lineEnd)) {
      const pending = followDollarRow(source, runs, reached, first, last, lineStart, lineEnd);
      if (pending >= 0) {
        from.push(lineStart);
        const end = pending === runStart.length ? source.length : runLineEnd[pending]!;
        reach.push(Math.max(end, reach.at(-1) ?? 0));
      }
    }
    first = last;
  }
  return { from, reach };
}

const dollarLookaheads = new WeakMap<MarkdownSourceLedger, DollarLookahead>();

export function rememberDollarLookahead(
  ledger: MarkdownSourceLedger,
  lookahead: DollarLookahead,
): void {
  dollarLookaheads.set(ledger, lookahead);
}

export function cachedDollarLookahead(ledger: MarkdownSourceLedger): DollarLookahead {
  let lookahead = dollarLookaheads.get(ledger);
  if (!lookahead) {
    lookahead = dollarLookaheadOf(ledger.source);
    dollarLookaheads.set(ledger, lookahead);
  }
  return lookahead;
}

/** The line holding `offset` is read while a `$` lookahead from an earlier line is pending. */
export function insideDollarLookahead(
  lookahead: DollarLookahead,
  source: string,
  offset: number,
): boolean {
  const line = lineStartOf(source, offset);
  let low = 0;
  let high = lookahead.from.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lookahead.from[middle]! < line) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found >= 0 && lookahead.reach[found]! >= line;
}

/**
 * `insideDollarLookahead` for one line, reading only the text through that line's end: a
 * run closing past it reaches the end of that text, which already covers the line.
 */
export function markdownLineInsideDollarLookahead(source: string, offset: number): boolean {
  const line = lineStartOf(source, offset);
  if (line === 0 || source.lastIndexOf("$", line - 1) < 0) return false;
  const prefix = source.slice(0, lineEndOf(source, line));
  return insideDollarLookahead(dollarLookaheadOf(prefix), prefix, line);
}

/** Block kinds of front matter (the mdast frontmatter extension adds `toml`). */
export const FRONT_MATTER_KINDS: ReadonlySet<string> = new Set(["yaml", "toml"]);

export const FRONT_MATTER_FENCE = /^\uFEFF?(?:-{3}|\+{3})[ \t]*(?:\r\n|\r|\n|$)/u;

interface DefinitionEntry {
  readonly kind: "link" | "footnote";
  readonly identifier: string;
  /** Redeclares the definition, closed by a blank line. */
  readonly declaration: string;
}

export interface DefinitionIndex {
  readonly counts: ReadonlyMap<string, number>;
  /** One entry per identifier, footnotes first: a link definition or thematic break at column 0
   * closes a footnote definition, so an indented window line cannot continue the last one. */
  readonly entries: ReadonlyArray<DefinitionEntry>;
}

const definitionIndexes = new WeakMap<ReadonlyArray<MarkdownRawBlock>, DefinitionIndex>();

export function definitionKey(kind: "link" | "footnote", identifier: string): string {
  return `${kind}\u0000${identifier}`;
}

export function definitionIndexOf(raw: ReadonlyArray<MarkdownRawBlock>): DefinitionIndex {
  const existing = definitionIndexes.get(raw);
  if (existing) return existing;
  const counts = new Map<string, number>();
  const footnotes: DefinitionEntry[] = [];
  const links: DefinitionEntry[] = [];
  for (const entry of raw) {
    for (const definition of entry.facts.definitions) {
      const key = definitionKey(definition.kind, definition.identifier);
      const count = counts.get(key) ?? 0;
      counts.set(key, count + 1);
      if (count > 0) continue;
      // Only presence matters to inline parsing; a placeholder target keeps lines short.
      if (definition.kind === "footnote") {
        footnotes.push({
          kind: "footnote",
          identifier: definition.identifier,
          declaration: `[^${definition.label}]: x\n\n`,
        });
      } else {
        links.push({
          kind: "link",
          identifier: definition.identifier,
          declaration: `[${definition.label}]: #\n\n`,
        });
      }
    }
  }
  const index = { counts, entries: [...footnotes, ...links] };
  definitionIndexes.set(raw, index);
  return index;
}

/** The global definition set stays the same after replacing `removed` with `inserted`. */
export function sameDefinitionSet(
  index: DefinitionIndex,
  removed: ReadonlyArray<MarkdownRawBlock>,
  inserted: ReadonlyArray<MarkdownRawBlock>,
): boolean {
  const delta = new Map<string, number>();
  for (const entry of removed) {
    for (const definition of entry.facts.definitions) {
      const key = definitionKey(definition.kind, definition.identifier);
      delta.set(key, (delta.get(key) ?? 0) - 1);
    }
  }
  for (const entry of inserted) {
    for (const definition of entry.facts.definitions) {
      const key = definitionKey(definition.kind, definition.identifier);
      delta.set(key, (delta.get(key) ?? 0) + 1);
    }
  }
  for (const [key, change] of delta) {
    const before = index.counts.get(key) ?? 0;
    if (before > 0 !== before + change > 0) return false;
  }
  return true;
}

/** micromark's label comparison, then mdast's lower-cased identifier. */
function normalizedIdentifier(label: string): string {
  return label
    .replace(/[\t\n\r ]+/gu, " ")
    .replace(/^ | $/gu, "")
    .toLowerCase()
    .toUpperCase()
    .toLowerCase();
}

const MAX_LABEL_LENGTH = 999;

/**
 * Every bracketed text that could be a reference label (`[label]`, `[text][label]`, `[^note]`),
 * normalized. A label holds no unescaped bracket and at most 999 characters, so this is a
 * superset of the labels micromark looks up.
 */
function referenceCandidates(text: string): {
  readonly links: ReadonlySet<string>;
  readonly footnotes: ReadonlySet<string>;
} {
  const links = new Set<string>();
  const footnotes = new Set<string>();
  for (let open = text.indexOf("["); open >= 0; open = text.indexOf("[", open + 1)) {
    const limit = Math.min(text.length, open + 2 + MAX_LABEL_LENGTH);
    for (let index = open + 1; index < limit; index += 1) {
      const code = text.charCodeAt(index);
      if (code === 92) {
        index += 1;
        continue;
      }
      if (code === 91) break;
      if (code === 93) {
        const label = text.slice(open + 1, index);
        links.add(normalizedIdentifier(label));
        if (label.startsWith("^")) footnotes.add(normalizedIdentifier(label.slice(1)));
        break;
      }
    }
  }
  return { links, footnotes };
}

/** Synthetic definitions a window needs: those whose labels the window may reference. */
export interface WindowDeclarations {
  readonly text: string;
  /** Identifiers the declarations must parse to, in order. */
  readonly identifiers: ReadonlyArray<string>;
}

export const NO_DECLARATIONS: WindowDeclarations = { text: "", identifiers: [] };

export function windowDeclarations(index: DefinitionIndex, body: string): WindowDeclarations {
  if (index.entries.length === 0) return NO_DECLARATIONS;
  const candidates = referenceCandidates(body);
  let text = "";
  const identifiers: string[] = [];
  for (const entry of index.entries) {
    const used =
      entry.kind === "footnote"
        ? candidates.footnotes.has(entry.identifier)
        : candidates.links.has(entry.identifier);
    if (!used) continue;
    text += entry.declaration;
    identifiers.push(entry.identifier);
  }
  return identifiers.length === 0 ? NO_DECLARATIONS : { text, identifiers };
}

const SYNTHETIC_KINDS = new Set(["definition", "footnoteDefinition"]);

/**
 * Parse `source[windowStart, windowEnd)` as part of the whole document: definitions the window
 * may reference are redeclared outside it so references resolve the same way, and front matter
 * is recognised only at the start of the file. Returns the blocks that start in the window, or
 * null when the redeclarations did not parse as expected or a block runs past the window.
 */
export function parseWindow(
  source: string,
  windowStart: number,
  windowEnd: number,
  declarations: WindowDeclarations,
  idFor: (
    index: number,
    kind: MarkdownSourceBlock["kind"],
    start: number,
    contentEnd: number,
  ) => string,
  detachSource: boolean,
): MarkdownRawBlock[] | null {
  const body = source.slice(windowStart, windowEnd);
  const declarationCount = declarations.identifiers.length;
  const atEnd = windowEnd === source.length;
  let text: string;
  let offsetDelta: number;
  if (windowStart === 0) {
    // The file start can hold a BOM and front matter, so redeclare after the window instead.
    // A window holding the whole file needs no redeclarations.
    text = declarationCount > 0 && !atEnd ? `${body}\n\n***\n\n${declarations.text}` : body;
    offsetDelta = source.startsWith("\uFEFF") ? 1 : 0;
  } else {
    // Always start after a thematic break and a blank line: the state a fresh-start block has in
    // the whole document, and the window can begin with an interior U+FEFF without micromark
    // dropping it as a byte order mark.
    const prefix = `${declarations.text}***\n\n`;
    text = prefix + body;
    offsetDelta = windowStart - prefix.length;
  }
  // A piece of a text is not the text: a parse or block range that fails on the piece proves
  // nothing about the whole. The caller widens the window or parses the whole text, where a
  // real refusal surfaces.
  try {
    return parsedWindowBlocks(
      text,
      source,
      windowStart,
      windowEnd,
      declarations,
      offsetDelta,
      idFor,
      detachSource,
    );
  } catch {
    return null;
  }
}

function parsedWindowBlocks(
  text: string,
  source: string,
  windowStart: number,
  windowEnd: number,
  declarations: WindowDeclarations,
  offsetDelta: number,
  idFor: (
    index: number,
    kind: MarkdownSourceBlock["kind"],
    start: number,
    contentEnd: number,
  ) => string,
  detachSource: boolean,
): MarkdownRawBlock[] | null {
  const declarationCount = declarations.identifiers.length;
  const atEnd = windowEnd === source.length;
  const root = parseMarkdownRoot(text, windowStart === 0);
  const syntheticStart = windowStart === 0 ? windowEnd : Number.NEGATIVE_INFINITY;
  const breakAt = windowStart === 0 ? 0 : declarationCount;
  let synthetic = 0;
  for (const node of root.children) {
    const start = (node.position?.start.offset ?? Number.NaN) + offsetDelta;
    const end = (node.position?.end.offset ?? Number.NaN) + offsetDelta;
    if (Number.isNaN(start) || Number.isNaN(end)) return null;
    if (start >= windowStart && start < windowEnd) continue;
    if (windowStart > 0 && end > windowStart) return null;
    if (windowStart === 0 && start < syntheticStart) return null;
    if (synthetic === breakAt) {
      if (node.type !== "thematicBreak") return null;
    } else {
      // A redeclared label must mean the same definition it came from.
      const declared = declarations.identifiers[synthetic > breakAt ? synthetic - 1 : synthetic];
      const identifier = (node as { readonly identifier?: unknown }).identifier;
      if (!SYNTHETIC_KINDS.has(node.type) || identifier !== declared) return null;
    }
    synthetic += 1;
  }
  const expected = windowStart > 0 || (declarationCount > 0 && !atEnd) ? declarationCount + 1 : 0;
  if (synthetic !== expected) return null;
  return rawBlocksFromRoot(root, source, offsetDelta, windowStart, windowEnd, idFor, detachSource);
}

/** Default length of one piece of a chunked full parse. */
export const LEDGER_CHUNK_LENGTH = 16 * 1024;

interface ParsedChunk {
  readonly start: number;
  readonly end: number;
  /** Index of the chunk's first block in the whole result, and how many blocks it owns. */
  readonly first: number;
  readonly count: number;
}

export interface ChunkedLedgerParse {
  readonly raw: ReadonlyArray<MarkdownRawBlock>;
  readonly dollars: DollarLookahead;
}

/**
 * Restart at a proven block boundary with a following block for lookahead.
 * Reparse chunks that use definitions once all labels are known, requiring the same
 * block boundaries and kinds. Return null if a whole parse is needed.
 */
export function* parseMarkdownSourceInChunks(
  source: string,
  chunkLength = LEDGER_CHUNK_LENGTH,
): Generator<undefined, ChunkedLedgerParse | null, undefined> {
  const dollars = dollarLookaheadOf(source);
  const raw: MarkdownRawBlock[] = [];
  const chunks: ParsedChunk[] = [];
  const idFor = (index: number, kind: MarkdownSourceBlock["kind"]) =>
    `source-${raw.length + index + 1}-${kind}`;
  const frontMatter = FRONT_MATTER_FENCE.test(source);
  let start = 0;
  let pendingStart = -1;
  let length = Math.max(1, chunkLength);
  while (start < source.length) {
    const end = Math.min(source.length, start + length);
    const atEnd = end === source.length;
    const blocks = parseWindow(source, start, end, NO_DECLARATIONS, idFor, false);
    if (!blocks) {
      if (atEnd) return null;
      length *= 2;
      continue;
    }
    // A later piece cannot recognise front matter, so the first piece must hold all of it.
    const frontMatterOpen =
      start === 0 &&
      frontMatter &&
      !atEnd &&
      (blocks.length < 2 || !FRONT_MATTER_KINDS.has(blocks[0]!.block.kind));
    // The piece starts on the line of the block the previous piece stopped before.
    if (start > 0 && blocks[0]?.block.start !== pendingStart) return null;
    if (atEnd) {
      chunks.push({ start, end, first: raw.length, count: blocks.length });
      for (const entry of blocks) raw.push(entry);
      break;
    }
    let restart = -1;
    if (!frontMatterOpen) {
      for (let index = blocks.length - 2; index >= 1; index -= 1) {
        const block = blocks[index]!.block;
        const previous = blocks[index - 1]!.block;
        const lineStart = lineStartOf(source, block.start);
        if (
          isBlankRange(source, lineStart, block.start) &&
          lineStart >= previous.contentEnd &&
          startsLikeFreshParse(source, block.start, previous) &&
          !insideDollarLookahead(dollars, source, block.start)
        ) {
          restart = index;
          break;
        }
      }
    }
    if (restart < 0) {
      length *= 2;
      continue;
    }
    chunks.push({ start, end, first: raw.length, count: restart });
    for (let index = 0; index < restart; index += 1) raw.push(blocks[index]!);
    pendingStart = blocks[restart]!.block.start;
    start = lineStartOf(source, pendingStart);
    length = Math.max(1, chunkLength);
    yield undefined;
  }

  const definitions = definitionIndexOf(raw);
  if (definitions.entries.length === 0 || chunks.length < 2) return { raw, dollars };
  for (const chunk of chunks) {
    const declarations = windowDeclarations(definitions, source.slice(chunk.start, chunk.end));
    if (declarations.identifiers.length === 0) continue;
    const blocks = parseWindow(
      source,
      chunk.start,
      chunk.end,
      declarations,
      (index, kind) => `source-${chunk.first + index + 1}-${kind}`,
      false,
    );
    if (!blocks || blocks.length < chunk.count) return null;
    for (let index = 0; index < chunk.count; index += 1) {
      const before = raw[chunk.first + index]!.block;
      const after = blocks[index]!.block;
      if (
        after.start !== before.start ||
        after.contentEnd !== before.contentEnd ||
        after.end !== before.end ||
        after.kind !== before.kind
      )
        return null;
      raw[chunk.first + index] = blocks[index]!;
    }
    yield undefined;
  }
  return { raw, dollars };
}

import {
  createMarkdownSourceLedger,
  INCREMENTAL_WINDOW_LENGTH,
  type MarkdownSourceBlock,
  type MarkdownSourceLedger,
  type MarkdownSourceTextSpan,
} from "@scientfactory/scient-markdown";
import type { Mark, Node as ProseMirrorNode } from "prosemirror-model";

import { scientMarkdownParser, scientMarkdownSchema, scientMarkdownSerializer } from "./schema";

/**
 * Exact inline correspondence between rich positions and Markdown source offsets, per top-level
 * block: ledger text spans decoded character by character, aligned with the rich text and atoms
 * from both ends. Disagreement stays local and maps to the nearest aligned edge.
 */

export interface ScientInlineAnchorContext {
  /** The rich document, one top-level node per entry of `blockRanges`. */
  readonly document: ProseMirrorNode;
  /** The Markdown source `blockRanges` index into (the session's current draft). */
  readonly source: string;
  readonly blockRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;
  /** Ledger of exactly `source`, when known; otherwise only the queried block is parsed. */
  readonly ledger?: MarkdownSourceLedger | null;
  /** A ledger naming the document's link and footnote definitions, for that one-block parse. */
  readonly definitionsLedger?: MarkdownSourceLedger | null;
}

/**
 * `caret`: a collapsed cursor. `start` / `end`: the lower / upper end of a selection; hidden
 * syntax at a selection end is left outside it, a partly covered character or atom inside it.
 */
export type ScientInlineAnchorBias = "caret" | "start" | "end";

export interface ScientInlineSelection {
  readonly anchor: number;
  readonly head: number;
}

/** The source offset showing a document position. */
export function inlineSourceOffsetForDocumentPosition(
  context: ScientInlineAnchorContext,
  position: number,
  bias: ScientInlineAnchorBias = "caret",
): number | null {
  if (!Number.isFinite(position) || !consistent(context)) return null;
  const { document } = context;
  const offsets = childOffsets(document);
  const count = document.childCount;
  const clamped = Math.min(Math.max(0, Math.trunc(position)), document.content.size);
  let index = lastAtOrBefore(offsets, clamped);
  if (index < 0) index = 0;
  const nodeStart = offsets[index]!;
  if (clamped === nodeStart && bias === "end" && index > 0) {
    // A selection ending before a block ends with the block before it.
    return sourceAtEnd(context, index - 1, "end");
  }
  if (clamped === nodeStart) return sourceAtStart(context, index, bias);
  const node = document.child(index);
  if (clamped >= nodeStart + node.nodeSize) {
    // Only the document end lies past the last node.
    return sourceAtEnd(context, count - 1, bias);
  }
  const anchors = blockAnchors(context, index);
  const from = context.blockRanges[index]!.from;
  return from + sourceInBlock(anchors, clamped - nodeStart, bias);
}

/** The document position showing a source offset. */
export function inlineDocumentPositionForSourceOffset(
  context: ScientInlineAnchorContext,
  offset: number,
  bias: ScientInlineAnchorBias = "caret",
): number | null {
  if (!Number.isFinite(offset) || !consistent(context)) return null;
  const { source, blockRanges } = context;
  let clamped = Math.min(Math.max(0, Math.trunc(offset)), source.length);
  if (splitsSurrogatePair(source, clamped)) clamped += bias === "end" ? 1 : -1;
  const offsets = childOffsets(context.document);
  let index = lastBlockAtOrBefore(blockRanges, clamped);
  if (index < 0) return offsets[0]! + firstPosition(blockAnchors(context, 0));
  const anchors = blockAnchors(context, index);
  const inside = clamped - blockRanges[index]!.from;
  if (inside > anchors.contentLength && index + 1 < blockRanges.length) {
    // Blank lines between blocks: a selection end stays with the block it follows.
    if (bias === "end") return offsets[index]! + lastPosition(anchors);
    index += 1;
    return offsets[index]! + firstPosition(blockAnchors(context, index));
  }
  const mapped = positionInBlock(anchors, inside, bias);
  if (mapped === "next" && index + 1 < blockRanges.length) {
    return offsets[index + 1]! + firstPosition(blockAnchors(context, index + 1));
  }
  return offsets[index]! + (mapped === "next" ? lastPosition(anchors) : mapped);
}

/** The source selection showing a document selection; a reversed selection stays reversed. */
export function inlineSourceSelectionForDocumentSelection(
  context: ScientInlineAnchorContext,
  anchor: number,
  head: number,
): ScientInlineSelection | null {
  if (anchor === head) {
    const caret = inlineSourceOffsetForDocumentPosition(context, anchor, "caret");
    return caret === null ? null : { anchor: caret, head: caret };
  }
  const forward = anchor < head;
  const start = inlineSourceOffsetForDocumentPosition(context, forward ? anchor : head, "start");
  const end = inlineSourceOffsetForDocumentPosition(context, forward ? head : anchor, "end");
  if (start === null || end === null) return null;
  const upper = Math.max(start, end);
  return forward ? { anchor: start, head: upper } : { anchor: upper, head: start };
}

/** The document selection showing a source selection; a reversed selection stays reversed. */
export function inlineDocumentSelectionForSourceSelection(
  context: ScientInlineAnchorContext,
  anchor: number,
  head: number,
): ScientInlineSelection | null {
  if (anchor === head) {
    const caret = inlineDocumentPositionForSourceOffset(context, anchor, "caret");
    return caret === null ? null : { anchor: caret, head: caret };
  }
  const forward = anchor < head;
  const start = inlineDocumentPositionForSourceOffset(context, forward ? anchor : head, "start");
  const end = inlineDocumentPositionForSourceOffset(context, forward ? head : anchor, "end");
  if (start === null || end === null) return null;
  // Hidden syntax alone (a selected `**`) collapses rather than inverting.
  const upper = Math.max(start, end);
  return forward ? { anchor: start, head: upper } : { anchor: upper, head: start };
}

function consistent(context: ScientInlineAnchorContext): boolean {
  return (
    context.blockRanges.length > 0 && context.blockRanges.length === context.document.childCount
  );
}

const offsetTables = new WeakMap<ProseMirrorNode, Int32Array>();

/** Start positions of the document's children; built once per document version. */
function childOffsets(document: ProseMirrorNode): Int32Array {
  let table = offsetTables.get(document);
  if (!table) {
    table = new Int32Array(document.childCount);
    let offset = 0;
    for (let index = 0; index < document.childCount; index += 1) {
      table[index] = offset;
      offset += document.child(index).nodeSize;
    }
    offsetTables.set(document, table);
  }
  return table;
}

function lastAtOrBefore(values: Int32Array, value: number): number {
  let low = 0;
  let high = values.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (values[middle]! <= value) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

function lastBlockAtOrBefore(
  ranges: ReadonlyArray<{ readonly from: number }>,
  offset: number,
): number {
  let low = 0;
  let high = ranges.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (ranges[middle]!.from <= offset) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

function sourceAtStart(
  context: ScientInlineAnchorContext,
  index: number,
  bias: ScientInlineAnchorBias,
): number {
  const anchors = blockAnchors(context, index);
  const first = anchors.points[0]!;
  return context.blockRanges[index]!.from + (bias === "end" ? first.after : first.before);
}

function sourceAtEnd(
  context: ScientInlineAnchorContext,
  index: number,
  bias: ScientInlineAnchorBias,
): number {
  const anchors = blockAnchors(context, index);
  const last = anchors.points[anchors.points.length - 1]!;
  return context.blockRanges[index]!.from + (bias === "start" ? last.before : last.after);
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false;
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/** Kind of the source between two consecutive anchor points. */
const Gap = {
  /** Block syntax between textblocks (list markers, table pipes): carets go forward. */
  Structure: 0,
  /** Inside one character's or atom's source, or an unaligned region: nearest edge. */
  Unit: 1,
  /** A whole atom block: carets and starts before it, ends after it. */
  Atom: 2,
} as const;
type Gap = (typeof Gap)[keyof typeof Gap];

interface AnchorPoint {
  /** Position relative to the top-level node's start. */
  readonly position: number;
  /** Source offset (relative to the block start) attached to what precedes the position. */
  readonly after: number;
  /** Source offset attached to what follows the position. */
  readonly before: number;
  /**
   * Where typing at the position goes in source: `after`, or past a link's closing syntax when
   * the position ends a link (links do not extend to text typed after them).
   */
  readonly caret: number;
}

interface BlockAnchors {
  /** Sorted by position; `after` and `before` are non-decreasing too. */
  readonly points: ReadonlyArray<AnchorPoint>;
  /** `gaps[i]`: what lies between `points[i]` and `points[i + 1]`. */
  readonly gaps: ReadonlyArray<Gap>;
  /** Length of the block's own source, without trailing blank lines. */
  readonly contentLength: number;
}

function firstPosition(anchors: BlockAnchors): number {
  return anchors.points[0]!.position;
}

function lastPosition(anchors: BlockAnchors): number {
  return anchors.points[anchors.points.length - 1]!.position;
}

function sourceInBlock(
  anchors: BlockAnchors,
  position: number,
  bias: ScientInlineAnchorBias,
): number {
  const { points, gaps } = anchors;
  // Last point at or before the position.
  let low = 0;
  let high = points.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (points[middle]!.position <= position) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  if (found < 0) {
    const first = points[0]!;
    return bias === "end" ? first.after : first.before;
  }
  const point = points[found]!;
  if (point.position === position || found === points.length - 1) {
    if (point.position !== position) return bias === "caret" ? point.caret : point.after;
    return bias === "start" ? point.before : bias === "caret" ? point.caret : point.after;
  }
  const next = points[found + 1]!;
  if (gaps[found] === Gap.Structure) {
    return bias === "end" ? point.after : next.before;
  }
  if (gaps[found] === Gap.Atom) return bias === "end" ? next.after : point.before;
  if (bias === "start") return point.before;
  if (bias === "end") return next.after;
  return position - point.position <= next.position - position ? point.caret : next.before;
}

/** A position relative to the node, or "next": the offset lies in syntax after the block. */
function positionInBlock(
  anchors: BlockAnchors,
  offset: number,
  bias: ScientInlineAnchorBias,
): number | "next" {
  const { points, gaps } = anchors;
  // Last point whose preceding content ends at or before the offset.
  let low = 0;
  let high = points.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (points[middle]!.after <= offset) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  if (found < 0) return points[0]!.position;
  const point = points[found]!;
  if (offset <= point.before) {
    // In hidden syntax at the point (or exactly at it). Several points can share one source
    // offset (an empty textblock); the first wins for carets and starts, the last for ends.
    if (bias === "end") return point.position;
    let first = found;
    while (first > 0 && points[first - 1]!.before >= offset) first -= 1;
    return points[first]!.position;
  }
  if (found === points.length - 1) {
    // Trailing syntax of the block (a closing fence or delimiter).
    return bias === "start" ? "next" : point.position;
  }
  const next = points[found + 1]!;
  if (gaps[found] === Gap.Structure) {
    return bias === "end" ? point.position : next.position;
  }
  if (gaps[found] === Gap.Atom) return bias === "end" ? next.position : point.position;
  if (bias === "start") return point.position;
  if (bias === "end") return next.position;
  return offset - point.before <= next.after - offset ? point.position : next.position;
}

interface CachedAnchors {
  readonly content: string;
  readonly anchors: BlockAnchors;
}

// A rich node can outlive a provisional mapping. Key exact positions by their parsed
// block and provisional ones by the available definitions, without retaining the ledger.
type AnchorCache = WeakMap<ProseMirrorNode, CachedAnchors>;
const withoutDefinitions: AnchorCache = new WeakMap();
const anchorCaches = new WeakMap<MarkdownSourceBlock | MarkdownSourceLedger, AnchorCache>();

function anchorsFor(input: MarkdownSourceBlock | MarkdownSourceLedger | null): AnchorCache {
  if (!input) return withoutDefinitions;
  let cache = anchorCaches.get(input);
  if (!cache) {
    cache = new WeakMap();
    anchorCaches.set(input, cache);
  }
  return cache;
}

function blockAnchors(context: ScientInlineAnchorContext, index: number): BlockAnchors {
  const node = context.document.child(index);
  const range = context.blockRanges[index]!;
  const block = ledgerBlock(context, range.from);
  const content = block
    ? block.source
    : context.source.slice(range.from, Math.max(range.from, range.to));
  const anchorCache = anchorsFor(block ?? context.definitionsLedger ?? null);
  const cached = anchorCache.get(node);
  if (cached && cached.content === content) return cached.anchors;
  const anchors = buildBlockAnchors(node, content, block, context.definitionsLedger ?? null);
  anchorCache.set(node, { content, anchors });
  return anchors;
}

/** The current ledger's block starting at `start`, when the ledger is of the current source. */
function ledgerBlock(
  context: ScientInlineAnchorContext,
  start: number,
): MarkdownSourceBlock | null {
  const ledger = context.ledger;
  if (!ledger || ledger.source !== context.source) return null;
  const blocks = ledger.blocks;
  let low = 0;
  let high = blocks.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const blockStart = blocks[middle]!.start;
    if (blockStart === start) return blocks[middle]!;
    if (blockStart < start) low = middle + 1;
    else high = middle - 1;
  }
  return null;
}

const definitionStubs = new WeakMap<MarkdownSourceLedger, ReadonlyMap<string, string>>();

/** A reference label as Markdown compares it: case-folded, whitespace collapsed. */
function referenceKey(caret: string, label: string): string {
  return `${caret}${label.trim().replace(/\s+/gu, " ").toLowerCase().toUpperCase()}`;
}

/** Minimal definitions with the document's labels, by reference key. */
function definitionsOf(ledger: MarkdownSourceLedger): ReadonlyMap<string, string> {
  let stubs = definitionStubs.get(ledger);
  if (!stubs) {
    const byKey = new Map<string, string>();
    for (const context of ledger.contextSources) {
      const match = /^\[(\^?)((?:[^[\]\\\r\n]|\\.)+)\]:/u.exec(context);
      if (!match) continue;
      const key = referenceKey(match[1]!, match[2]!);
      if (!byKey.has(key)) byKey.set(key, `[${match[1]}${match[2]}]: ${match[1] ? "x" : "#"}`);
    }
    stubs = byKey;
    definitionStubs.set(ledger, stubs);
  }
  return stubs;
}

/**
 * The definitions a block can use: inline syntax such as `[label]` or `[^1]` parses differently
 * when its label is defined. Only labels the block mentions are kept. Appended after the block,
 * they leave its offsets unchanged.
 */
function definitionsFor(content: string, ledger: MarkdownSourceLedger | null): string {
  if (!ledger || !content.includes("[")) return "";
  const stubs = definitionsOf(ledger);
  if (stubs.size === 0) return "";
  const used: string[] = [];
  const seen = new Set<string>();
  for (const match of content.matchAll(/\[(\^?)((?:[^[\]\\]|\\.)+)\]/gu)) {
    const key = referenceKey(match[1]!, match[2]!);
    const stub = stubs.get(key);
    if (stub !== undefined && !seen.has(key)) {
      seen.add(key);
      used.push(stub);
    }
  }
  return used.join("\n\n");
}

/**
 * What a block without a ledger is parsed as: the block and the definitions it uses, or null
 * past the incremental ledger's synchronous budget (definitions included). Such a block is
 * aligned without a parse.
 */
export function inlineAnchorParseInput(
  content: string,
  definitionsLedger: MarkdownSourceLedger | null,
): string | null {
  const own = content.trimEnd();
  if (own.length > INCREMENTAL_WINDOW_LENGTH) return null;
  const stubs = definitionsFor(own, definitionsLedger);
  const input = stubs ? `${own}\n\n${stubs}\n` : own;
  return input.length > INCREMENTAL_WINDOW_LENGTH ? null : input;
}

function parsedBlock(
  content: string,
  definitionsLedger: MarkdownSourceLedger | null,
): MarkdownSourceBlock | null {
  const input = inlineAnchorParseInput(content, definitionsLedger);
  if (input === null) return null;
  let ledger: MarkdownSourceLedger;
  try {
    ledger = createMarkdownSourceLedger(input);
  } catch {
    // A draft fragment is not always a document the parser accepts alone.
    return null;
  }
  const block = ledger.blocks[0];
  if (!block || block.start !== 0) return null;
  const second = ledger.blocks[1];
  if (second && second.start < content.trimEnd().length) return null;
  return block;
}

/** One visible source character: what it reads as and the source it occupies. */
interface SourceCharacter {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

function buildBlockAnchors(
  node: ProseMirrorNode,
  content: string,
  ledgerBlock: MarkdownSourceBlock | null,
  definitionsLedger: MarkdownSourceLedger | null,
): BlockAnchors {
  const block = ledgerBlock ?? parsedBlock(content, definitionsLedger);
  const contentLength = block ? block.contentEnd - block.start : content.trimEnd().length;
  const textblocks = richTextblocks(node);
  if (textblocks.length === 0) return atomAnchors(node, contentLength);
  const source = block ? block.source : content;
  const characters = block ? sourceCharacters(block) : rawCharacters(content, contentLength);
  const units = richUnits(textblocks);
  const alignment = align(units, characters, source, contentLength);
  return anchorsFromAlignment(units, alignment, source, contentLength);
}

/** Before the node: the block start; after it: the block's end. */
function atomAnchors(node: ProseMirrorNode, contentLength: number): BlockAnchors {
  return {
    points: [
      { position: 0, after: 0, before: 0, caret: 0 },
      {
        position: node.nodeSize,
        after: contentLength,
        before: contentLength,
        caret: contentLength,
      },
    ],
    gaps: [Gap.Atom],
    contentLength,
  };
}

/**
 * Source characters of an unparsed block, read as paragraph text: escapes and entities decoded,
 * a line ending owning the spaces before it and the next line's indentation or `>`, hard breaks
 * left as syntax. Alignment from both ends then keeps ordinary text exact; syntax it meets (a
 * list marker, a delimiter) only stops the alignment there.
 */
function rawCharacters(content: string, length: number): SourceCharacter[] {
  const characters: SourceCharacter[] = [];
  let index = 0;
  const lineEnd = (at: number) =>
    content[at] === "\n" ? 1 : content[at] === "\r" && content[at + 1] === "\n" ? 2 : 0;
  const afterPrefix = (at: number) => {
    while (at < length && " \t>".includes(content[at]!)) at += 1;
    return at;
  };
  while (index < length) {
    const character = content[index]!;
    let spaces = index;
    while (spaces < length && (content[spaces] === " " || content[spaces] === "\t")) spaces += 1;
    const ending = spaces < length ? lineEnd(spaces) : 0;
    if (ending > 0) {
      const next = afterPrefix(spaces + ending);
      // Two spaces before a line ending are a hard break: syntax, not a character.
      if (!content.slice(index, spaces).startsWith("  ")) {
        characters.push({ text: "\n", start: index, end: next });
      }
      index = next;
      continue;
    }
    if (character === "\\") {
      const escapedEnding = lineEnd(index + 1);
      if (escapedEnding > 0) {
        // A backslash before a line ending is a hard break.
        index = afterPrefix(index + 1 + escapedEnding);
        continue;
      }
      if (ASCII_PUNCTUATION.test(content[index + 1] ?? "")) {
        characters.push({ text: content[index + 1]!, start: index, end: index + 2 });
        index += 2;
        continue;
      }
    }
    if (character === "&") {
      ENTITY.lastIndex = index;
      const match = ENTITY.exec(content);
      const decoded = match ? scientMarkdownParser.tokenizer.utils.unescapeAll(match[0]) : null;
      if (match && decoded !== match[0]) {
        for (const unit of decoded!.split("")) {
          characters.push({ text: unit, start: index, end: index + match[0].length });
        }
        index += match[0].length;
        continue;
      }
    }
    characters.push({ text: character, start: index, end: index + 1 });
    index += 1;
  }
  return characters;
}

function sourceCharacters(block: MarkdownSourceBlock): SourceCharacter[] {
  const characters: SourceCharacter[] = [];
  const source = block.source;
  for (const span of block.textSpans) {
    const value = block.logicalText.slice(span.textStart, span.textEnd);
    const start = span.sourceStart - block.start;
    const end = span.sourceEnd - block.start;
    const decoded = decodeSpan(source, span, start, end, value);
    if (decoded) {
      for (const character of decoded) characters.push(character);
      continue;
    }
    // Undecodable: its characters share the whole span, so no anchor lies inside it.
    for (const text of normalizedUnits(value)) characters.push({ text, start, end });
  }
  return characters;
}

/** UTF-16 units of a value, with CRLF read as one line ending like the rich text does. */
function normalizedUnits(value: string): string[] {
  const units: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "\r" && value[index + 1] === "\n") continue;
    units.push(value[index]!);
  }
  return units;
}

function decodeSpan(
  source: string,
  span: MarkdownSourceTextSpan,
  start: number,
  end: number,
  value: string,
): SourceCharacter[] | null {
  if (start < 0 || end > source.length || start > end) return null;
  const slice = source.slice(start, end);
  if (span.direct && slice === value) {
    const characters: SourceCharacter[] = [];
    for (let index = 0; index < value.length; index += 1) {
      characters.push({ text: value[index]!, start: start + index, end: start + index + 1 });
    }
    return characters;
  }
  return (
    (slice.startsWith("`") ? decodeInlineCode(slice, start, value) : null) ??
    decodeText(slice, start, value) ??
    decodeCodeBlock(slice, start, value)
  );
}

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/u;
const ENTITY = /&(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/uy;

/**
 * Text as mdast reads it: escapes and entities decoded, CRLF a line ending, container prefixes
 * and indentation after a line ending and spaces before one dropped.
 */
function decodeText(slice: string, base: number, value: string): SourceCharacter[] | null {
  const characters: SourceCharacter[] = [];
  let index = 0;
  let valueIndex = 0;
  const push = (text: string, from: number, to: number) =>
    characters.push({ text, start: base + from, end: base + to });
  const skipLinePrefix = () => {
    while (
      index < slice.length &&
      " \t>".includes(slice[index]!) &&
      slice[index] !== value[valueIndex]
    )
      index += 1;
  };
  while (valueIndex < value.length) {
    if (index >= slice.length) return null;
    const character = slice[index]!;
    const expected = value[valueIndex]!;
    if (character === "\\" && ASCII_PUNCTUATION.test(slice[index + 1] ?? "")) {
      if (expected !== slice[index + 1]) return null;
      push(expected, index, index + 2);
      index += 2;
      valueIndex += 1;
      continue;
    }
    if (character === "&") {
      ENTITY.lastIndex = index;
      const match = ENTITY.exec(slice);
      if (match) {
        const decoded = scientMarkdownParser.tokenizer.utils.unescapeAll(match[0]);
        if (decoded !== match[0] && value.startsWith(decoded, valueIndex)) {
          for (const unit of decoded) {
            for (let part = 0; part < unit.length; part += 1)
              push(unit[part]!, index, index + match[0].length);
          }
          index += match[0].length;
          valueIndex += decoded.length;
          continue;
        }
      }
    }
    if (
      expected === "\n" &&
      (character === "\n" || (character === "\r" && slice[index + 1] === "\n"))
    ) {
      // A line ending owns the next line's container prefix and indentation: a caret after it
      // belongs before the next visible character.
      const from = index;
      index += character === "\r" ? 2 : 1;
      valueIndex += 1;
      skipLinePrefix();
      push("\n", from, index);
      continue;
    }
    if (character === expected) {
      push(expected, index, index + 1);
      index += 1;
      valueIndex += 1;
      continue;
    }
    if (character === " " || character === "\t") {
      let next = index;
      while (next < slice.length && (slice[next] === " " || slice[next] === "\t")) next += 1;
      if (next === slice.length || slice[next] === "\n" || slice[next] === "\r") {
        index = next;
        continue;
      }
    }
    return null;
  }
  return /^[ \t\r\n]*$/u.test(slice.slice(index)) ? characters : null;
}

/** Inline code: inside the backtick fence, one padding space each side, line endings as spaces. */
function decodeInlineCode(slice: string, base: number, value: string): SourceCharacter[] | null {
  let fence = 0;
  while (slice[fence] === "`") fence += 1;
  if (slice.length < fence * 2 || slice.slice(slice.length - fence) !== "`".repeat(fence)) {
    return null;
  }
  for (const padding of [0, 1]) {
    const from = fence + padding;
    const to = slice.length - fence - padding;
    if (to < from) continue;
    if (padding === 1 && (slice[fence] !== " " || slice[slice.length - fence - 1] !== " "))
      continue;
    const characters: SourceCharacter[] = [];
    let valueIndex = 0;
    let index = from;
    let matched = true;
    while (index < to) {
      const lineEnding = slice[index] === "\r" && slice[index + 1] === "\n" ? 2 : 1;
      const read = slice[index] === "\r" || slice[index] === "\n" ? " " : slice[index]!;
      if (value[valueIndex] !== read) {
        matched = false;
        break;
      }
      const width = slice[index] === "\r" ? lineEnding : 1;
      characters.push({ text: read, start: base + index, end: base + index + width });
      index += width;
      valueIndex += 1;
    }
    if (matched && valueIndex === value.length) return characters;
  }
  return null;
}

/**
 * Code block content: each value line is the end of its source line (the fence's indentation and
 * any container prefix come first), lines in order after an opening fence line.
 */
function decodeCodeBlock(slice: string, base: number, value: string): SourceCharacter[] | null {
  const lines: Array<{ readonly start: number; readonly end: number; readonly next: number }> = [];
  let lineStart = 0;
  while (lineStart <= slice.length) {
    const newline = slice.indexOf("\n", lineStart);
    const next = newline < 0 ? slice.length + 1 : newline + 1;
    const end =
      newline < 0
        ? slice.length
        : newline > 0 && slice[newline - 1] === "\r"
          ? newline - 1
          : newline;
    lines.push({ start: lineStart, end, next });
    lineStart = next;
  }
  const fenced = /^[ \t>]*(?:```|~~~)/u.test(slice);
  const valueLines = value.split(/\r?\n/u);
  const first = fenced ? 1 : 0;
  if (first + valueLines.length > lines.length) return null;
  const characters: SourceCharacter[] = [];
  for (let line = 0; line < valueLines.length; line += 1) {
    const text = valueLines[line]!;
    const sourceLine = lines[first + line]!;
    const lineText = slice.slice(sourceLine.start, sourceLine.end);
    if (!lineText.endsWith(text)) return null;
    const offset = sourceLine.end - text.length;
    for (let index = 0; index < text.length; index += 1) {
      characters.push({
        text: text[index]!,
        start: base + offset + index,
        end: base + offset + index + 1,
      });
    }
    if (line < valueLines.length - 1) {
      // The line ending owns the next line's indentation and container prefix.
      const nextLine = lines[first + line + 1]!;
      characters.push({
        text: "\n",
        start: base + sourceLine.end,
        end: base + nextLine.end - valueLines[line + 1]!.length,
      });
    }
  }
  return characters;
}

interface RichTextblock {
  /** Content start, relative to the top-level node's start. */
  readonly start: number;
  readonly end: number;
  readonly firstUnit: number;
  readonly lastUnit: number;
}

interface RichUnits {
  readonly nodes: Array<ProseMirrorNode | null>;
  readonly marks: Array<readonly Mark[]>;
  readonly texts: string[];
  /** Position before the unit, relative to the top-level node's start. */
  readonly positions: number[];
  readonly textblocks: RichTextblock[];
}

function richTextblocks(node: ProseMirrorNode): Array<{ node: ProseMirrorNode; start: number }> {
  if (node.isAtom || node.isLeaf) return [];
  if (node.isTextblock) return [{ node, start: 1 }];
  const textblocks: Array<{ node: ProseMirrorNode; start: number }> = [];
  node.descendants((child, position) => {
    if (child.isTextblock) {
      textblocks.push({ node: child, start: position + 2 });
      return false;
    }
    return !child.isAtom;
  });
  return textblocks;
}

function richUnits(textblocks: Array<{ node: ProseMirrorNode; start: number }>): RichUnits {
  const units: RichUnits = { nodes: [], marks: [], texts: [], positions: [], textblocks: [] };
  for (const textblock of textblocks) {
    const firstUnit = units.positions.length;
    textblock.node.forEach((child, offset) => {
      const position = textblock.start + offset;
      if (child.isText) {
        const text = child.text!;
        for (let index = 0; index < text.length; index += 1) {
          units.nodes.push(null);
          units.marks.push(child.marks);
          units.texts.push(text[index]!);
          units.positions.push(position + index);
        }
      } else {
        units.nodes.push(child);
        units.marks.push(child.marks);
        units.texts.push(child.textContent);
        units.positions.push(position);
      }
    });
    units.textblocks.push({
      start: textblock.start,
      end: textblock.start + textblock.node.content.size,
      firstUnit,
      lastUnit: units.positions.length,
    });
  }
  return units;
}

const markdownOfAtoms = new WeakMap<ProseMirrorNode, string | null>();

/** The exact Markdown an inline atom is written as, when it has one fixed spelling. */
function atomMarkdown(node: ProseMirrorNode): string | null {
  if (markdownOfAtoms.has(node)) return markdownOfAtoms.get(node)!;
  let markdown: string | null = null;
  if (node.type.name === "inline_math") {
    const delimiter = String(node.attrs.delimiter);
    const tex = String(node.attrs.tex);
    markdown =
      delimiter === "\\("
        ? `\\(${tex}\\)`
        : delimiter === "\\["
          ? `\\[${tex}\\]`
          : `${delimiter}${tex}${delimiter}`;
  } else {
    try {
      const paragraph = scientMarkdownSchema.nodes.paragraph?.create(null, node);
      const document =
        paragraph && scientMarkdownSchema.topNodeType.createAndFill(null, [paragraph]);
      const serialized = document ? scientMarkdownSerializer.serialize(document) : "";
      markdown = serialized.replace(/\r?\n$/u, "") || null;
    } catch {
      markdown = null;
    }
  }
  markdownOfAtoms.set(node, markdown);
  return markdown;
}

const HARD_BREAK = /\\\r?\n|[ \t]{2,}\r?\n|<br\s*\/?\s*>/iuy;

/** Length of the atom's Markdown at `offset`, or -1. */
function atomAt(node: ProseMirrorNode, source: string, offset: number): number {
  if (node.type.name === "hard_break") {
    HARD_BREAK.lastIndex = offset;
    const match = HARD_BREAK.exec(source);
    return match ? match[0].length : -1;
  }
  const markdown = atomMarkdown(node);
  return markdown !== null && source.startsWith(markdown, offset) ? markdown.length : -1;
}

interface Alignment {
  /** Per unit: source range, or start -1 when unaligned. */
  readonly starts: Int32Array;
  readonly ends: Int32Array;
}

function sameText(rich: string, source: string): boolean {
  return rich === source || (source === "\n" && rich === " ");
}

function align(
  units: RichUnits,
  characters: ReadonlyArray<SourceCharacter>,
  source: string,
  contentLength: number,
): Alignment {
  const count = units.texts.length;
  const forward = alignForward(units, characters, source, contentLength);
  const starts = new Int32Array(count).fill(-1);
  const ends = new Int32Array(count).fill(-1);
  if (forward.units === count && forward.characters === characters.length) {
    starts.set(forward.starts);
    ends.set(forward.ends);
    return { starts, ends };
  }
  const backward = alignBackward(units, characters, source);
  for (let unit = 0; unit < count; unit += 1) {
    const fromStart = unit < forward.units;
    const fromEnd = unit >= backward.units;
    if (fromStart && fromEnd) {
      if (
        forward.starts[unit] === backward.starts[unit] &&
        forward.ends[unit] === backward.ends[unit]
      ) {
        starts[unit] = forward.starts[unit]!;
        ends[unit] = forward.ends[unit]!;
      }
    } else if (fromStart) {
      starts[unit] = forward.starts[unit]!;
      ends[unit] = forward.ends[unit]!;
    } else if (fromEnd) {
      starts[unit] = backward.starts[unit]!;
      ends[unit] = backward.ends[unit]!;
    }
  }
  // Keep source order: an alignment from one end that overtakes the other is not trusted.
  let previousEnd = 0;
  for (let unit = 0; unit < count; unit += 1) {
    if (starts[unit]! < 0) continue;
    if (starts[unit]! < previousEnd) {
      starts[unit] = -1;
      ends[unit] = -1;
      continue;
    }
    previousEnd = ends[unit]!;
  }
  return { starts, ends };
}

interface PartialAlignment {
  /** Units aligned from the start (forward) or from `units` to the end (backward). */
  readonly units: number;
  /** Source characters consumed, same direction. */
  readonly characters: number;
  readonly starts: Int32Array;
  readonly ends: Int32Array;
}

function alignForward(
  units: RichUnits,
  characters: ReadonlyArray<SourceCharacter>,
  source: string,
  contentLength: number,
): PartialAlignment {
  const count = units.texts.length;
  const starts = new Int32Array(count);
  const ends = new Int32Array(count);
  let character = 0;
  let cursor = 0;
  let unit = 0;
  for (; unit < count; unit += 1) {
    const atom = units.nodes[unit];
    const text = units.texts[unit]!;
    if (!atom) {
      const next = characters[character];
      if (!next || !sameText(text, next.text)) break;
      starts[unit] = next.start;
      ends[unit] = next.end;
      character += 1;
      cursor = next.end;
      continue;
    }
    // An atom showing the source's own text (a citation, a result value's number).
    if (text.length > 0 && matchesAt(characters, character, text)) {
      starts[unit] = characters[character]!.start;
      ends[unit] = characters[character + text.length - 1]!.end;
      character += text.length;
      cursor = ends[unit]!;
      continue;
    }
    // Otherwise its exact Markdown, before the next visible character's source ends.
    const limit = characters[character]?.start ?? contentLength;
    let found = -1;
    let length = -1;
    for (let offset = cursor; offset <= limit && found < 0; offset += 1) {
      length = atomAt(atom, source, offset);
      if (length >= 0) found = offset;
    }
    if (found < 0) break;
    const end = found + length;
    let absorbed = character;
    while (absorbed < characters.length && characters[absorbed]!.start < end) {
      if (characters[absorbed]!.end > end) break;
      absorbed += 1;
    }
    if (absorbed < characters.length && characters[absorbed]!.start < end) break;
    starts[unit] = found;
    ends[unit] = end;
    character = absorbed;
    cursor = end;
  }
  return { units: unit, characters: character, starts, ends };
}

function alignBackward(
  units: RichUnits,
  characters: ReadonlyArray<SourceCharacter>,
  source: string,
): PartialAlignment {
  const count = units.texts.length;
  const starts = new Int32Array(count);
  const ends = new Int32Array(count);
  let character = characters.length;
  let cursor = source.length;
  let unit = count - 1;
  for (; unit >= 0; unit -= 1) {
    const atom = units.nodes[unit];
    const text = units.texts[unit]!;
    if (!atom) {
      const previous = characters[character - 1];
      if (!previous || !sameText(text, previous.text)) break;
      starts[unit] = previous.start;
      ends[unit] = previous.end;
      character -= 1;
      cursor = previous.start;
      continue;
    }
    if (
      text.length > 0 &&
      character >= text.length &&
      matchesAt(characters, character - text.length, text)
    ) {
      starts[unit] = characters[character - text.length]!.start;
      ends[unit] = characters[character - 1]!.end;
      character -= text.length;
      cursor = starts[unit]!;
      continue;
    }
    // Otherwise its exact Markdown, ending after the previous visible character's source starts.
    const limit = characters[character - 1]?.end ?? 0;
    let found = -1;
    let length = -1;
    const lowest = Math.max(0, limit - maximumAtomLength(atom));
    for (let offset = cursor - 1; offset >= lowest && found < 0; offset -= 1) {
      const candidate = atomAt(atom, source, offset);
      if (candidate >= 0 && offset + candidate <= cursor && offset + candidate >= limit) {
        found = offset;
        length = candidate;
      }
    }
    if (found < 0) break;
    let absorbed = character;
    while (absorbed > 0 && characters[absorbed - 1]!.end > found) {
      if (characters[absorbed - 1]!.start < found) break;
      absorbed -= 1;
    }
    if (absorbed > 0 && characters[absorbed - 1]!.end > found) break;
    starts[unit] = found;
    ends[unit] = found + length;
    character = absorbed;
    cursor = found;
  }
  return { units: unit + 1, characters: characters.length - character, starts, ends };
}

function maximumAtomLength(atom: ProseMirrorNode): number {
  if (atom.type.name === "hard_break") return 64;
  return atomMarkdown(atom)?.length ?? 0;
}

function matchesAt(
  characters: ReadonlyArray<SourceCharacter>,
  from: number,
  text: string,
): boolean {
  if (from < 0 || from + text.length > characters.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (!sameText(text[index]!, characters[from + index]!.text)) return false;
  }
  return true;
}

function anchorsFromAlignment(
  units: RichUnits,
  alignment: Alignment,
  source: string,
  contentLength: number,
): BlockAnchors {
  const points: AnchorPoint[] = [];
  const gaps: Gap[] = [];
  const { starts, ends } = alignment;
  let lastSource = 0;
  let skipped = false;
  let sameTextblock = false;
  const add = (position: number, after: number, before: number, caret = after) => {
    if (points.length > 0) {
      const previous = points[points.length - 1]!;
      gaps.push(
        skipped || (sameTextblock && position > previous.position) ? Gap.Unit : Gap.Structure,
      );
    }
    points.push({ position, after, before, caret });
    lastSource = before;
    skipped = false;
  };
  for (const textblock of units.textblocks) {
    sameTextblock = false;
    const { firstUnit, lastUnit } = textblock;
    if (firstUnit === lastUnit) {
      // An empty textblock: where the preceding visible content ends.
      add(textblock.start, lastSource, lastSource);
      sameTextblock = true;
      continue;
    }
    for (let unit = firstUnit; unit <= lastUnit; unit += 1) {
      const previous = unit > firstUnit ? unit - 1 : -1;
      const next = unit < lastUnit ? unit : -1;
      const previousAligned = previous >= 0 && starts[previous]! >= 0;
      const nextAligned = next >= 0 && starts[next]! >= 0;
      const position = next >= 0 ? units.positions[next]! : textblock.end;
      if (!previousAligned && !nextAligned) {
        if (previous >= 0 || next >= 0) skipped = true;
        continue;
      }
      if (
        previous >= 0 &&
        next >= 0 &&
        !units.nodes[previous] &&
        !units.nodes[next] &&
        isHighSurrogate(units.texts[previous]!) &&
        isLowSurrogate(units.texts[next]!)
      ) {
        skipped = true;
        continue;
      }
      if (
        previousAligned &&
        nextAligned &&
        starts[next] === starts[previous] &&
        ends[next] === ends[previous]
      ) {
        // Two characters of one undecodable span: no position between them is exact.
        skipped = true;
        continue;
      }
      const after = previousAligned ? ends[previous]! : starts[next]!;
      let before = Math.max(after, nextAligned ? starts[next]! : ends[previous]!);
      const caret =
        previousAligned && endsLink(units, previous, next)
          ? linkExit(source, after, nextAligned ? before : contentLength)
          : previous < 0 && nextAligned && startsLink(units, next)
            ? linkEntry(source, before)
            : after;
      // A link closing a textblock: its closing syntax belongs to this position.
      if (!nextAligned) before = Math.max(before, caret);
      add(position, after, before, caret);
      sameTextblock = true;
    }
  }
  if (points.length === 0) {
    return {
      points: [{ position: units.textblocks[0]?.start ?? 0, after: 0, before: 0, caret: 0 }],
      gaps: [],
      contentLength,
    };
  }
  return { points, gaps, contentLength };
}

/** Whether a link mark of the unit before the position does not continue after it. */
function endsLink(units: RichUnits, previous: number, next: number): boolean {
  const before = units.marks[previous]!;
  const after = next >= 0 ? units.marks[next]! : [];
  return before.some((mark) => mark.type.spec.inclusive === false && !mark.isInSet(after));
}

/** Whether the unit after a textblock's start is linked: typing there is not. */
function startsLink(units: RichUnits, next: number): boolean {
  return units.marks[next]!.some((mark) => mark.type.spec.inclusive === false);
}

/** Before a link's opening `[` or an autolink's `<` that ends at `offset`. */
function linkEntry(source: string, offset: number): number {
  return source[offset - 1] === "[" || source[offset - 1] === "<" ? offset - 1 : offset;
}

/**
 * The end of a link's closing syntax that starts at `offset` (`]`, `](destination "title")`,
 * `][label]`, or an autolink's `>`), read with markdown-it's own link helpers. `offset` when no
 * closing syntax is there (a bare URL) or it would reach past `limit`.
 */
function linkExit(source: string, offset: number, limit: number): number {
  const helpers = scientMarkdownParser.tokenizer.helpers;
  const skipSpace = (position: number) => {
    while (position < limit && /[ \t\r\n]/u.test(source[position]!)) position += 1;
    return position;
  };
  let end = offset;
  if (source[offset] === ">") end = offset + 1;
  else if (source[offset] === "]") {
    end = offset + 1;
    if (source[end] === "(") {
      let position = skipSpace(end + 1);
      if (source[position] !== ")") {
        const destination = helpers.parseLinkDestination(source, position, limit);
        if (!destination.ok) return offset;
        position = skipSpace(destination.pos);
        if (position < limit && source[position] !== ")") {
          const title = helpers.parseLinkTitle(source, position, limit);
          if (!title.ok) return offset;
          position = skipSpace(title.pos);
        }
      }
      if (source[position] !== ")") return offset;
      end = position + 1;
    } else if (source[end] === "[") {
      const close = source.indexOf("]", end);
      if (close < 0) return offset;
      end = close + 1;
    }
  }
  return end <= limit ? end : offset;
}

function isHighSurrogate(text: string): boolean {
  const code = text.charCodeAt(0);
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(text: string): boolean {
  const code = text.charCodeAt(0);
  return code >= 0xdc00 && code <= 0xdfff;
}

import {
  applyMarkdownSourcePatches,
  type MarkdownSourceBlock,
  type MarkdownSourceTextSpan,
} from "@scientfactory/scient-markdown";
import { Fragment, type Node as ProseMirrorNode } from "prosemirror-model";

import { scientMarkdownParseContext } from "./parseContext";
import type { MarkdownParseEnvironment } from "./projection";
import { scientMarkdownParser, scientMarkdownSchema, scientMarkdownSerializer } from "./schema";

/**
 * Writing one rich block back as Markdown: its exact source when unchanged, a narrow text patch
 * when only text inside one source span changed, otherwise the block serializer. These are pure
 * functions of the block, its parsed baseline and the document's reference definitions;
 * `writeback.ts` decides which blocks need them.
 */

/** Parse `source` reading the document's definitions; speculative text never changes them. */
export function parseWithContext(source: string, environment: MarkdownParseEnvironment) {
  return scientMarkdownParser.parse(source, scientMarkdownParseContext(environment));
}

export function sourceIdOf(node: ProseMirrorNode): string | null {
  const sourceId = node.attrs.sourceId;
  return typeof sourceId === "string" && sourceId.length > 0 ? sourceId : null;
}

export function sourceCopyIdOf(node: ProseMirrorNode): string | null {
  const sourceCopyId = node.attrs.sourceCopyId;
  return typeof sourceCopyId === "string" && sourceCopyId.length > 0 ? sourceCopyId : null;
}

/**
 * Text after which a `$` cannot open inline math (the editor's single-dollar rule): math there
 * is written `\(…\)`, which reads as the same math.
 */
const ENDS_BEFORE_DOLLAR_MATH = /[\p{L}\p{N}$]$/u;

function isDollarMath(node: ProseMirrorNode | null | undefined): node is ProseMirrorNode {
  return node?.type.name === "inline_math" && node.attrs.delimiter === "$";
}

/** `node` with each `$` inline math that text it cannot open after precedes written `\(…\)`. */
function withReadableInlineMath(node: ProseMirrorNode): ProseMirrorNode {
  if (node.isLeaf) return node;
  const children: ProseMirrorNode[] = [];
  let changed = false;
  node.forEach((child, _offset, index) => {
    const previous = index > 0 ? node.child(index - 1) : null;
    const next =
      isDollarMath(child) && previous?.isText && ENDS_BEFORE_DOLLAR_MATH.test(previous.text!)
        ? child.type.create({ ...child.attrs, delimiter: "\\(" }, null, child.marks)
        : withReadableInlineMath(child);
    changed ||= next !== child;
    children.push(next);
  });
  return changed ? node.copy(Fragment.from(children)) : node;
}

export function serializeNode(node: ProseMirrorNode, lineEnding: "\n" | "\r\n"): string {
  if (node.type.name === "raw_block") return String(node.attrs.source);
  const document = scientMarkdownSchema.topNodeType.createAndFill(null, [
    withReadableInlineMath(node),
  ]);
  if (!document) throw new Error(`Unable to serialize Markdown node '${node.type.name}'.`);
  return scientMarkdownSerializer.serialize(document).replace(/\r\n?|\n/gu, lineEnding);
}

/**
 * Attributes but source ids; with `readAlike`, inline math written `\(` as if written `$`; with
 * `tasksAlike`, a ticked task as if unticked.
 */
function comparableAttrs(node: ProseMirrorNode, readAlike = false, tasksAlike = false): string {
  const attrs = Object.fromEntries(
    Object.entries(node.attrs).filter(([name]) => name !== "sourceId" && name !== "sourceCopyId"),
  );
  if (readAlike && node.type.name === "inline_math" && attrs.delimiter === "\\(") {
    attrs.delimiter = "$";
  }
  if (tasksAlike && attrs.taskChecked === true) attrs.taskChecked = false;
  return JSON.stringify(attrs);
}

/** `readAlike`: `\(` and `$` inline math are alike, as when proving what written text reads as. */
export function hasSameProjectedContent(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  readAlike = false,
): boolean {
  if (before === after) return true;
  if (
    before.type !== after.type ||
    comparableAttrs(before, readAlike) !== comparableAttrs(after, readAlike) ||
    before.text !== after.text ||
    before.childCount !== after.childCount ||
    JSON.stringify(before.marks) !== JSON.stringify(after.marks)
  )
    return false;
  for (let index = 0; index < before.childCount; index += 1) {
    if (!hasSameProjectedContent(before.child(index), after.child(index), readAlike)) return false;
  }
  return true;
}

function sameTextStructure(before: ProseMirrorNode, after: ProseMirrorNode): boolean {
  if (before === after) return true;
  if (
    before.type !== after.type ||
    before.childCount !== after.childCount ||
    comparableAttrs(before, false, true) !== comparableAttrs(after, false, true) ||
    JSON.stringify(before.marks) !== JSON.stringify(after.marks)
  )
    return false;
  for (let index = 0; index < before.childCount; index++) {
    if (!sameTextStructure(before.child(index), after.child(index))) return false;
  }
  return true;
}

function textDifference(before: string, after: string) {
  let start = 0;
  while (start < before.length && start < after.length) {
    const beforePoint = before.codePointAt(start);
    const afterPoint = after.codePointAt(start);
    if (beforePoint !== afterPoint) break;
    start += beforePoint !== undefined && beforePoint > 0xffff ? 2 : 1;
  }
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (beforeEnd > start && afterEnd > start) {
    const previousBefore = previousCodePointStart(before, beforeEnd);
    const previousAfter = previousCodePointStart(after, afterEnd);
    if (before.slice(previousBefore, beforeEnd) !== after.slice(previousAfter, afterEnd)) break;
    beforeEnd = previousBefore;
    afterEnd = previousAfter;
  }
  return { start, beforeEnd, replacement: after.slice(start, afterEnd) };
}

function previousCodePointStart(value: string, end: number): number {
  const last = value.charCodeAt(end - 1);
  if (last >= 0xdc00 && last <= 0xdfff && end > 1) {
    const preceding = value.charCodeAt(end - 2);
    if (preceding >= 0xd800 && preceding <= 0xdbff) return end - 2;
  }
  return end - 1;
}

/** One edit of a narrow patch, in the patched block's source (offsets from its start). */
interface TextPatchEdit {
  readonly start: number;
  readonly end: number;
  /** The source text it replaced. */
  readonly removed: string;
  /** The character between a task marker's brackets. */
  readonly task: boolean;
}

/** A block's source patched narrowly to read as a node, and the edits not proven before. */
interface PatchedTextBlock {
  readonly source: string;
  readonly edits: ReadonlyArray<TextPatchEdit>;
}

/** A text node's change, in the block's text and in the node. */
interface TextChange {
  /** The block's child holding it: a table's row. */
  readonly child: number;
  readonly nodeStart: number;
  readonly nodeEnd: number;
  readonly start: number;
  readonly beforeEnd: number;
  readonly localStart: number;
  readonly localBeforeEnd: number;
  readonly beforeText: string;
  readonly replacement: string;
  /** The TeX of `$` inline math right after the node that its new text no longer lets open. */
  readonly closedMath: string | null;
}

/** A text node added at, or removed from, the start or end of a table cell. */
interface CellEdgeChange {
  readonly row: number;
  readonly cell: number;
  readonly atStart: boolean;
  /** The text node's text: `added` when the cell gained it, else removed. */
  readonly text: string;
  readonly added: boolean;
  /** The TeX of `$` inline math right after added text that no longer lets it open. */
  readonly closedMath: string | null;
}

/** A task item ticked or unticked. */
interface TaskToggle {
  /** The block's child holding it. */
  readonly child: number;
  readonly before: ProseMirrorNode;
  readonly checked: boolean;
}

const TASK_MARKER = /^(?:[ \t>]*(?:[-+*]|\d{1,9}[.)]))+[ \t]+\[([ xX])\](?=\s|$)/gmu;

/**
 * Where the character between the brackets of each of the block's task items is, or null when the
 * lines that look like task items are not exactly those (one in a code block, say).
 */
function taskMarkers(source: string, block: ProseMirrorNode): Map<ProseMirrorNode, number> | null {
  const tasks: ProseMirrorNode[] = [];
  block.descendants((node) => {
    if (typeof node.attrs.taskChecked === "boolean") tasks.push(node);
  });
  const markers = [...source.matchAll(TASK_MARKER)];
  if (
    markers.length !== tasks.length ||
    markers.some((marker, index) => (marker[1] !== " ") !== tasks[index]!.attrs.taskChecked)
  )
    return null;
  return new Map(
    markers.map((marker, index) => [tasks[index]!, marker.index + marker[0].length - 2]),
  );
}

/**
 * The cell's children aligned with `before`'s, and the one unmarked text node at either end
 * that only one side has; null when they differ otherwise.
 */
function cellEdge(before: ProseMirrorNode, after: ProseMirrorNode) {
  const longer = after.childCount > before.childCount ? after : before;
  const shorter = longer === after ? before : after;
  if (longer.childCount !== shorter.childCount + 1) return null;
  for (const atStart of [true, false]) {
    const edge = longer.child(atStart ? 0 : longer.childCount - 1);
    if (!edge.isText || edge.marks.length > 0) continue;
    const skip = atStart ? 1 : 0;
    let same = true;
    for (let index = 0; same && index < shorter.childCount; index += 1) {
      same = sameTextStructure(shorter.child(index), longer.child(index + skip));
    }
    if (same) return { atStart, text: edge.text!, added: longer === after, skip };
  }
  return null;
}

/**
 * The changes between corresponding text nodes of two blocks of the same structure, the task
 * items ticked or unticked, and, in a table, text nodes added or removed at a cell's ends.
 */
function textChanges(
  baseline: ProseMirrorNode,
  next: ProseMirrorNode,
): { changes: TextChange[]; edges: CellEdgeChange[]; toggles: TaskToggle[] } | null {
  const changes: TextChange[] = [];
  const toggles: TaskToggle[] = [];
  const edges: CellEdgeChange[] = [];
  let offset = 0;
  const following = (parent: ProseMirrorNode, index: number) =>
    index + 1 < parent.childCount ? parent.child(index + 1) : null;
  const visit = (
    before: ProseMirrorNode,
    after: ProseMirrorNode,
    child: number,
    next: ProseMirrorNode | null,
  ): void => {
    if (before.isText) {
      const text = before.text!;
      if (before !== after && text !== after.text) {
        const diff = textDifference(text, after.text!);
        const closes =
          diff.beforeEnd === text.length &&
          isDollarMath(next) &&
          ENDS_BEFORE_DOLLAR_MATH.test(after.text!);
        changes.push({
          child,
          nodeStart: offset,
          nodeEnd: offset + text.length,
          start: offset + diff.start,
          beforeEnd: offset + diff.beforeEnd,
          localStart: diff.start,
          localBeforeEnd: diff.beforeEnd,
          beforeText: text,
          replacement: diff.replacement,
          closedMath: closes ? String(next.attrs.tex) : null,
        });
      }
      offset += text.length;
    } else if (before === after || before.isLeaf) offset += before.textContent.length;
    else {
      if (before.attrs.taskChecked !== after.attrs.taskChecked)
        toggles.push({ child, before, checked: after.attrs.taskChecked === true });
      before.forEach((node, _pos, index) =>
        visit(node, after.child(index), child, following(after, index)),
      );
    }
  };
  const visitCell = (
    before: ProseMirrorNode,
    after: ProseMirrorNode,
    row: number,
    cell: number,
  ) => {
    if (sameTextStructure(before, after)) {
      visit(before, after, row, null);
      return true;
    }
    if (
      before.type !== after.type ||
      comparableAttrs(before) !== comparableAttrs(after) ||
      JSON.stringify(before.marks) !== JSON.stringify(after.marks)
    )
      return false;
    const edge = cellEdge(before, after);
    if (!edge) return false;
    const { atStart, text, added, skip } = edge;
    const closes =
      added && atStart && isDollarMath(following(after, 0)) && ENDS_BEFORE_DOLLAR_MATH.test(text);
    edges.push({
      row,
      cell,
      atStart,
      text,
      added,
      closedMath: closes ? String(after.child(1).attrs.tex) : null,
    });
    // Visit the aligned children in order; the removed text node takes its place in `before`.
    const shared = Math.min(before.childCount, after.childCount);
    if (!added && atStart) offset += text.length;
    for (let index = 0; index < shared; index += 1) {
      const b = before.child(added ? index : index + skip);
      const a = after.child(added ? index + skip : index);
      visit(b, a, row, following(after, added ? index + skip : index));
    }
    if (!added && !atStart) offset += text.length;
    return true;
  };
  if (baseline.type.name === "table" && next.type.name === "table") {
    if (
      baseline.childCount !== next.childCount ||
      comparableAttrs(baseline) !== comparableAttrs(next) ||
      JSON.stringify(baseline.marks) !== JSON.stringify(next.marks)
    )
      return null;
    for (let row = 0; row < baseline.childCount; row += 1) {
      const before = baseline.child(row);
      const after = next.child(row);
      if (
        before.type !== after.type ||
        before.childCount !== after.childCount ||
        comparableAttrs(before) !== comparableAttrs(after)
      )
        return null;
      for (let cell = 0; cell < before.childCount; cell += 1) {
        if (!visitCell(before.child(cell), after.child(cell), row, cell)) return null;
      }
    }
    return { changes, edges, toggles };
  }
  if (!sameTextStructure(baseline, next)) return null;
  baseline.forEach((node, _pos, index) =>
    visit(node, next.child(index), index, following(next, index)),
  );
  return { changes, edges, toggles };
}

/**
 * markdown-it's cells of the table row line `[lineStart, lineEnd)` (its `escapedSplit` on the
 * trimmed line, an empty first and last cell dropped): each cell's segment between the pipes,
 * and its trimmed content.
 */
function rowCells(source: string, lineStart: number, lineEnd: number) {
  const line = source.slice(lineStart, lineEnd);
  const from = lineStart + (line.length - line.trimStart().length);
  const to = lineStart + line.trimEnd().length;
  const segments: Array<{ from: number; to: number }> = [];
  let last = from;
  for (let at = from; at < to; at += 1) {
    if (source.charCodeAt(at) === 0x7c && (at === from || source.charCodeAt(at - 1) !== 0x5c)) {
      segments.push({ from: last, to: at });
      last = at + 1;
    }
  }
  segments.push({ from: last, to });
  if (segments.length > 0 && segments[0]!.from === segments[0]!.to) segments.shift();
  if (segments.length > 0 && segments.at(-1)!.from === segments.at(-1)!.to) segments.pop();
  return segments.map((segment) => {
    const text = source.slice(segment.from, segment.to);
    const start = segment.from + (text.length - text.trimStart().length);
    return { ...segment, start, end: Math.max(start, segment.from + text.trimEnd().length) };
  });
}

/** One replacement of a narrow patch, in the original block's source. */
interface PatchPart {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
  readonly removed: string;
  readonly task?: boolean;
  readonly row: number;
}

/** The source replacement for a cell edge change in `block`, or null. */
function cellEdgePart(block: MarkdownSourceBlock, edge: CellEdgeChange): PatchPart | null {
  const source = block.source;
  const lineStarts = [0];
  for (let at = 0; at < source.length; at += 1) {
    const code = source.charCodeAt(at);
    if (code === 0x0a || (code === 0x0d && source.charCodeAt(at + 1) !== 0x0a)) {
      lineStarts.push(at + 1);
    }
  }
  const lineIndex = edge.row === 0 ? 0 : edge.row + 1;
  const lineStart = lineStarts[lineIndex];
  if (lineStart === undefined) return null;
  let lineEnd = lineStart;
  while (lineEnd < source.length && !/[\r\n]/u.test(source[lineEnd]!)) lineEnd += 1;
  const cell = rowCells(source, lineStart, lineEnd)[edge.cell];
  if (!cell) return null;
  const row = edge.row;
  if (!edge.added) {
    const start = edge.atStart ? cell.start : cell.end - edge.text.length;
    if (start < cell.start || source.slice(start, start + edge.text.length) !== edge.text) {
      return null;
    }
    return { start, end: start + edge.text.length, replacement: "", removed: edge.text, row };
  }
  if (cell.start === cell.end) {
    // An empty cell: its padding is written anew around the text.
    const removed = source.slice(cell.from, cell.to);
    return { start: cell.from, end: cell.to, replacement: ` ${edge.text} `, removed, row };
  }
  const at = edge.atStart ? cell.start : cell.end;
  if (edge.closedMath === null) {
    return { start: at, end: at, replacement: edge.text, removed: "", row };
  }
  const math = `$${edge.closedMath}$`;
  if (!source.startsWith(math, at)) return null;
  return {
    start: at,
    end: at + math.length,
    replacement: `${edge.text}\\(${edge.closedMath}\\)`,
    removed: math,
    row,
  };
}

/**
 * The direct span holding a change, within its text node: at the end of one cell the next
 * cell's span starts at the same offset. Between two spans of the node, the caret is in the
 * second. `from` is the first span that ends at or after the change.
 */
function spanOf(spans: ReadonlyArray<MarkdownSourceTextSpan>, from: number, change: TextChange) {
  let found = -1;
  for (let index = from; index < spans.length; index += 1) {
    const span = spans[index]!;
    if (span.textStart > change.start) break;
    if (
      span.direct &&
      span.textStart >= change.nodeStart &&
      span.textEnd <= change.nodeEnd &&
      change.beforeEnd <= span.textEnd &&
      (found < 0 || (span.textStart === change.start && spans[found]!.textStart !== change.start))
    )
      found = index;
  }
  return found;
}

/**
 * Each of `rows` reads, under the table's header and delimiter rows, as the node's row; each
 * edit is on its row's line. The rows no edit touches are the node's: the text structure is the
 * same and their text did not change. No edit holds a line break, so each row keeps its line.
 */
function hasSamePatchedTableRows(
  patched: string,
  next: ProseMirrorNode,
  edits: ReadonlyArray<TextPatchEdit & { readonly row: number }>,
  rows: ReadonlySet<number>,
  environment: MarkdownParseEnvironment,
): boolean {
  if (next.type.name !== "table") return false;
  const lineStarts = [0];
  for (let at = patched.indexOf("\n"); at >= 0; at = patched.indexOf("\n", at + 1)) {
    lineStarts.push(at + 1);
  }
  if (lineStarts.at(-1) === patched.length) lineStarts.pop();
  if (lineStarts.length !== next.childCount + 1) return false;
  const lineOf = (index: number) => {
    const start = lineStarts[index]!;
    const end = patched.indexOf("\n", start);
    return patched.slice(start, end < 0 ? patched.length : end).replace(/\r$/u, "");
  };
  const header = `${lineOf(0)}\n${lineOf(1)}`;
  let line = 0;
  for (const edit of edits) {
    if (/[\r\n]/u.test(edit.removed) || /[\r\n]/u.test(patched.slice(edit.start, edit.end))) {
      return false;
    }
    while (line + 1 < lineStarts.length && lineStarts[line + 1]! <= edit.start) line += 1;
    if (line !== (edit.row === 0 ? 0 : edit.row + 1)) return false;
  }
  for (const row of rows) {
    const table = parseWithContext(
      row === 0 ? header : `${header}\n${lineOf(row + 1)}`,
      environment,
    );
    const read = table.firstChild;
    if (
      table.childCount !== 1 ||
      read?.type !== next.type ||
      read.childCount !== (row === 0 ? 1 : 2) ||
      !hasSameProjectedContent(read.child(0), next.child(0), true) ||
      !hasSameProjectedContent(read.child(row === 0 ? 0 : 1), next.child(row), true)
    )
      return false;
  }
  return true;
}

/**
 * The block's source with only checkboxes and the text inside exact mdast spans changed, proven
 * to read as `next` (a table row by row), or null: the serializer writes it. A function of the
 * block and `next`; children `next` shares with `proven`, a version already proven, are not
 * proven again.
 */
export function patchTextBlock(
  block: MarkdownSourceBlock,
  baseline: ProseMirrorNode,
  next: ProseMirrorNode,
  environment: MarkdownParseEnvironment,
  proven?: ProseMirrorNode,
): PatchedTextBlock | null {
  const found = textChanges(baseline, next);
  if (found === null) return null;
  const { changes, edges, toggles } = found;
  if (changes.length + edges.length + toggles.length === 0) return null;
  // Soft breaks become spaces but retain UTF-16 width, preserving narrow source mapping without
  // reflow. Atoms with different display text need the conservative unique-span fallback.
  const aligned = block.logicalText.replace(/\n/gu, " ") === baseline.textContent;
  let located = -1;
  const patches: Array<{ start: number; end: number; replacement: string }> = [];
  if (changes.length === 0) {
    // Only cell edges or checkboxes: located by their cells and markers.
  } else if (aligned) {
    let from = 0;
    for (const change of changes) {
      while (from < block.textSpans.length && block.textSpans[from]!.textEnd < change.start) {
        from += 1;
      }
      const index = spanOf(block.textSpans, from, change);
      if (index <= located) return null;
      const span = block.textSpans[index]!;
      located = index;
      patches.push({
        start: span.sourceStart - block.start + change.start - span.textStart,
        end: span.sourceStart - block.start + change.beforeEnd - span.textStart,
        replacement: change.replacement,
      });
    }
  } else {
    // mdast treats Scient inline atoms as ordinary source text while the rich tree exposes
    // their display label. Patch beside them only when the one changed text node occurs once
    // in an exact source span. Repeated text is ambiguous and falls back to the serializer.
    const change = changes[0]!;
    if (changes.length !== 1 || change.beforeText.length === 0) return null;
    const matches: number[] = [];
    for (const span of block.textSpans) {
      if (!span.direct) continue;
      const spanSource = block.source.slice(
        span.sourceStart - block.start,
        span.sourceEnd - block.start,
      );
      let match = spanSource.indexOf(change.beforeText);
      while (match >= 0) {
        matches.push(span.sourceStart - block.start + match);
        match = spanSource.indexOf(change.beforeText, match + 1);
      }
    }
    if (matches.length !== 1) return null;
    patches.push({
      start: matches[0]! + change.localStart,
      end: matches[0]! + change.localBeforeEnd,
      replacement: change.replacement,
    });
  }
  const parts: PatchPart[] = [];
  for (const [index, patch] of patches.entries()) {
    const change = changes[index]!;
    const removed = change.beforeText.slice(change.localStart, change.localBeforeEnd);
    if (block.source.slice(patch.start, patch.end) !== removed) return null;
    // Math the new text no longer lets open follows the node's text: it is written `\(…\)`.
    const math = change.closedMath === null ? "" : `$${change.closedMath}$`;
    if (!block.source.startsWith(math, patch.end)) return null;
    parts.push({
      start: patch.start,
      end: patch.end + math.length,
      replacement: math ? `${patch.replacement}\\(${change.closedMath}\\)` : patch.replacement,
      removed: removed + math,
      row: change.child,
    });
  }
  for (const edge of edges) {
    const part = cellEdgePart(block, edge);
    if (!part) return null;
    parts.push(part);
  }
  const markers = toggles.length > 0 ? taskMarkers(block.source, baseline) : null;
  for (const { child, before, checked } of toggles) {
    const start = markers?.get(before);
    if (start === undefined) return null;
    const removed = block.source[start]!;
    const replacement = checked ? "x" : " ";
    parts.push({ start, end: start + 1, replacement, removed, task: true, row: child });
  }
  parts.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let index = 1; index < parts.length; index += 1) {
    const previous = parts[index - 1]!;
    // Parts may not overlap, and two at one offset would leave their order to chance.
    if (parts[index]!.start < previous.end || parts[index]!.start === previous.start) return null;
  }
  // Children `proven` shares with `next` read as they did: their edits need no new proof.
  const fresh = (child: number) => !proven || proven.child(child) !== next.child(child);
  const edits: Array<TextPatchEdit & { readonly row: number }> = [];
  const rows = new Set<number>();
  let shift = 0;
  for (const part of parts) {
    if (fresh(part.row)) {
      rows.add(part.row);
      edits.push({
        start: part.start + shift,
        end: part.start + shift + part.replacement.length,
        removed: part.removed,
        task: part.task === true,
        row: part.row,
      });
    }
    shift += part.replacement.length - (part.end - part.start);
  }
  try {
    const source = applyMarkdownSourcePatches(block.source, parts);
    // A literal keystroke can introduce Markdown syntax. Only reuse a narrow patch when
    // reopening it means exactly the same thing as the live node.
    if (!hasSamePatchedTableRows(source, next, edits, rows, environment)) {
      const parsed = parseWithContext(source, environment);
      if (parsed.childCount !== 1 || !hasSameProjectedContent(parsed.child(0), next, true)) {
        return null;
      }
    }
    return { source, edits };
  } catch {
    // Unsafe source boundaries (surrogates/CRLF) use the normal serializer.
    return null;
  }
}

// Attributes that record where a node came from rather than what it means.
const WRITEBACK_METADATA = new Set([
  "sourceId",
  "sourceCopyId",
  "referenceLabel",
  "referenceHref",
  "referenceTitle",
]);

/** Whether a reopened block means what the live node shows. */
export function hasSameWritebackContent(before: ProseMirrorNode, after: ProseMirrorNode): boolean {
  const metadata = WRITEBACK_METADATA;
  const canonical = (node: ProseMirrorNode, trimEnd = false, trimStart = false): unknown => {
    const attrs = Object.fromEntries(
      Object.entries(node.attrs).filter(
        ([name]) =>
          !metadata.has(name) &&
          !(name === "tight" && ["bullet_list", "ordered_list"].includes(node.type.name)),
      ),
    );
    if (node.type.name === "image") attrs.alt = attrs.alt ?? "";
    // `\(…\)` and `$…$` are the same inline math.
    if (node.type.name === "inline_math" && attrs.delimiter === "\\(") attrs.delimiter = "$";
    const children = Array.from({ length: node.childCount }, (_, i) =>
      canonical(
        node.child(i),
        ["paragraph", "heading"].includes(node.type.name) && i === node.childCount - 1,
        ["paragraph", "heading"].includes(node.type.name) && i === 0,
      ),
    );
    return {
      type: node.type.name,
      attrs,
      text: node.isText
        ? (trimStart ? node.text?.replace(/^ +/u, "") : node.text)?.replace(
            trimEnd ? / +$/u : /$^/u,
            "",
          )
        : node.text,
      marks: node.marks.map((mark) => ({
        type: mark.type.name,
        attrs: Object.fromEntries(
          Object.entries(mark.attrs).filter(([name]) => !metadata.has(name)),
        ),
      })),
      content: children,
    };
  };
  return JSON.stringify(canonical(before)) === JSON.stringify(canonical(after));
}

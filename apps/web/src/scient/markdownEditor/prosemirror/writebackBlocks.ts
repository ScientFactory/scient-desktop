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

/**
 * The reference definitions markdown-it collects from a whole document. Definitions are block
 * syntax, so only markdown-it's normalization and block pass run (the same rules and order as
 * `parse`, without the inline pass, which never defines references).
 */
export function scientMarkdownReferenceDefinitions(source: string): MarkdownParseEnvironment {
  const tokenizer = scientMarkdownParser.tokenizer;
  const environment: MarkdownParseEnvironment = {};
  // markdown-it's `normalize` core rule.
  const normalized = source.replace(/\r\n?|\n/gu, "\n").replace(/\0/gu, "\uFFFD");
  tokenizer.block.parse(normalized, tokenizer, environment, []);
  return environment;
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

/** Attributes but source ids; with `readAlike`, inline math written `\(` as if written `$`. */
function comparableAttrs(node: ProseMirrorNode, readAlike = false): string {
  const attrs = Object.fromEntries(
    Object.entries(node.attrs).filter(([name]) => name !== "sourceId" && name !== "sourceCopyId"),
  );
  if (readAlike && node.type.name === "inline_math" && attrs.delimiter === "\\(") {
    attrs.delimiter = "$";
  }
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
    comparableAttrs(before) !== comparableAttrs(after) ||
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
export interface TextPatchEdit {
  readonly start: number;
  readonly end: number;
  /** The source text it replaced. */
  readonly removed: string;
}

/** A block's source patched narrowly to read as a node, and the edits not proven before. */
export interface PatchedTextBlock {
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

/** The changes between corresponding text nodes of two blocks of the same structure. */
function textChanges(baseline: ProseMirrorNode, next: ProseMirrorNode): TextChange[] | null {
  if (!sameTextStructure(baseline, next)) return null;
  const changes: TextChange[] = [];
  let offset = 0;
  const visit = (
    before: ProseMirrorNode,
    after: ProseMirrorNode,
    child: number,
    following: ProseMirrorNode | null,
  ): void => {
    if (before.isText) {
      const text = before.text!;
      if (before !== after && text !== after.text) {
        const diff = textDifference(text, after.text!);
        const closes =
          diff.beforeEnd === text.length &&
          isDollarMath(following) &&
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
          closedMath: closes ? String(following.attrs.tex) : null,
        });
      }
      offset += text.length;
    } else if (before === after || before.isLeaf) offset += before.textContent.length;
    else {
      const children = (parent: ProseMirrorNode, index: number) =>
        index + 1 < parent.childCount ? parent.child(index + 1) : null;
      before.forEach((node, _pos, index) =>
        visit(node, after.child(index), child, children(after, index)),
      );
    }
  };
  baseline.forEach((node, _pos, index) =>
    visit(
      node,
      next.child(index),
      index,
      index + 1 < next.childCount ? next.child(index + 1) : null,
    ),
  );
  return changes;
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
 * The block's source with only the text inside exact mdast spans changed, proven to read as
 * `next` (a table row by row), or null: the serializer writes it. A function of the block and
 * `next`; children `next` shares with `proven`, a version already proven, are not proven again.
 */
export function patchTextBlock(
  block: MarkdownSourceBlock,
  baseline: ProseMirrorNode,
  next: ProseMirrorNode,
  environment: MarkdownParseEnvironment,
  proven?: ProseMirrorNode,
): PatchedTextBlock | null {
  const changes = textChanges(baseline, next);
  if (changes === null || changes.length === 0) return null;
  // Soft breaks become spaces but retain UTF-16 width, preserving narrow source mapping without
  // reflow. Atoms with different display text need the conservative unique-span fallback.
  const aligned = block.logicalText.replace(/\n/gu, " ") === baseline.textContent;
  let located = -1;
  const patches: Array<{ start: number; end: number; replacement: string }> = [];
  if (aligned) {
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
  // Children `proven` shares with `next` read as they did: their edits need no new proof.
  const fresh = (child: number) => !proven || proven.child(child) !== next.child(child);
  const edits: Array<TextPatchEdit & { readonly row: number }> = [];
  const rows = new Set<number>();
  let shift = 0;
  for (const [index, patch] of patches.entries()) {
    const change = changes[index]!;
    const removed = change.beforeText.slice(change.localStart, change.localBeforeEnd);
    if (block.source.slice(patch.start, patch.end) !== removed) return null;
    // Math the new text no longer lets open follows the node's text: it is written `\(…\)`.
    const math = change.closedMath === null ? "" : `$${change.closedMath}$`;
    if (!block.source.startsWith(math, patch.end)) return null;
    if (math) {
      patch.end += math.length;
      patch.replacement += `\\(${change.closedMath}\\)`;
    }
    if (fresh(change.child)) {
      rows.add(change.child);
      edits.push({
        start: patch.start + shift,
        end: patch.start + shift + patch.replacement.length,
        removed: removed + math,
        row: change.child,
      });
    }
    shift += patch.replacement.length - (patch.end - patch.start);
  }
  try {
    const source = applyMarkdownSourcePatches(block.source, patches);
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

/** `patchTextBlock`'s source. */
export function minimallyPatchedTextBlock(
  block: MarkdownSourceBlock,
  baseline: ProseMirrorNode,
  next: ProseMirrorNode,
  environment: MarkdownParseEnvironment,
): string | null {
  return patchTextBlock(block, baseline, next, environment)?.source ?? null;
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

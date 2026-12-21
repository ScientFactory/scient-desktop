import {
  applyMarkdownSourcePatches,
  type MarkdownSourceBlock,
} from "@scientfactory/scient-markdown";
import type { Node as ProseMirrorNode } from "prosemirror-model";

import type { MarkdownParseEnvironment } from "./projection";
import { scientMarkdownParser, scientMarkdownSchema, scientMarkdownSerializer } from "./schema";

/**
 * Writing one rich block back as Markdown: its exact source when unchanged, a narrow text patch
 * when only text inside one source span changed, otherwise the block serializer. These are pure
 * functions of the block, its parsed baseline and the document's reference definitions;
 * `writeback.ts` decides which blocks need them.
 */

export function parseWithContext(source: string, environment: MarkdownParseEnvironment) {
  // markdown-it collects definitions into its environment while parsing.
  // Speculative source patches must not mutate the accepted document context.
  return scientMarkdownParser.parse(source, { references: { ...environment.references } });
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

export function serializeNode(node: ProseMirrorNode, lineEnding: "\n" | "\r\n"): string {
  if (node.type.name === "raw_block") return String(node.attrs.source);
  const document = scientMarkdownSchema.topNodeType.createAndFill(null, [node]);
  if (!document) throw new Error(`Unable to serialize Markdown node '${node.type.name}'.`);
  return scientMarkdownSerializer.serialize(document).replace(/\r\n?|\n/gu, lineEnding);
}

function comparableAttrs(node: ProseMirrorNode): string {
  const attrs = Object.fromEntries(
    Object.entries(node.attrs).filter(([name]) => name !== "sourceId" && name !== "sourceCopyId"),
  );
  return JSON.stringify(attrs);
}

export function hasSameProjectedContent(before: ProseMirrorNode, after: ProseMirrorNode): boolean {
  if (before === after) return true;
  if (
    before.type !== after.type ||
    comparableAttrs(before) !== comparableAttrs(after) ||
    before.text !== after.text ||
    before.childCount !== after.childCount ||
    JSON.stringify(before.marks) !== JSON.stringify(after.marks)
  )
    return false;
  for (let index = 0; index < before.childCount; index += 1) {
    if (!hasSameProjectedContent(before.child(index), after.child(index))) return false;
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

/** Validate one table row in its original header/alignment context.
 * Multiline and structural edits retain whole-block validation. */
function hasSamePatchedTableRow(
  block: MarkdownSourceBlock,
  baseline: ProseMirrorNode,
  next: ProseMirrorNode,
  patched: string,
  start: number,
  end: number,
  environment: MarkdownParseEnvironment,
): boolean {
  if (
    baseline.type.name !== "table" ||
    next.type !== baseline.type ||
    baseline.childCount !== next.childCount ||
    comparableAttrs(baseline) !== comparableAttrs(next)
  )
    return false;
  const beforeLines = block.source.split(/\r?\n/u);
  const afterLines = patched.split(/\r?\n/u);
  if (beforeLines.at(-1) === "") beforeLines.pop();
  if (afterLines.at(-1) === "") afterLines.pop();
  if (beforeLines.length !== baseline.childCount + 1 || afterLines.length !== beforeLines.length)
    return false;
  const line = block.source.slice(0, start).split("\n").length - 1;
  if (line === 1 || block.source.slice(start, end).includes("\n")) return false;
  if (!beforeLines.every((value, index) => index === line || value === afterLines[index]))
    return false;
  const row = line === 0 ? 0 : line - 1;
  for (let index = 0; index < baseline.childCount; index++) {
    if (index !== row && !hasSameProjectedContent(baseline.child(index), next.child(index)))
      return false;
  }
  const fragment = parseWithContext(
    (line === 0 ? afterLines.slice(0, 2) : [afterLines[0], afterLines[1], afterLines[line]]).join(
      "\n",
    ),
    environment,
  );
  const table = fragment.firstChild;
  return (
    fragment.childCount === 1 &&
    table?.type === next.type &&
    table.childCount === (line === 0 ? 1 : 2) &&
    hasSameProjectedContent(table.child(0), next.child(0)) &&
    hasSameProjectedContent(table.child(line === 0 ? 0 : 1), next.child(row))
  );
}

/**
 * Preserve list markers, table spacing, emphasis delimiters, and other local
 * syntax when an edit changes only text inside one exact mdast text span.
 * Structural or ambiguous edits deliberately fall back to the block
 * serializer.
 */
export function minimallyPatchedTextBlock(
  block: MarkdownSourceBlock,
  baseline: ProseMirrorNode,
  next: ProseMirrorNode,
  environment: MarkdownParseEnvironment,
): string | null {
  // Soft breaks become spaces but retain UTF-16 width, preserving narrow source mapping without
  // reflow. Atoms with different display text need the conservative unique-span fallback.
  const logicalOffsetsAligned = block.logicalText.replace(/\n/gu, " ") === baseline.textContent;
  if (baseline.textContent === next.textContent) return null;
  if (!sameTextStructure(baseline, next)) return null;
  // Concatenated text cannot locate an edit among identical cells/items.
  // Follow corresponding text nodes before calculating a narrow local diff.
  let offset = 0;
  const changes: Array<{
    readonly beforeText: string;
    readonly globalBeforeEnd: number;
    readonly globalStart: number;
    readonly localBeforeEnd: number;
    readonly localStart: number;
    readonly replacement: string;
  }> = [];
  const visit = (before: ProseMirrorNode, after: ProseMirrorNode): void => {
    if (before.isText) {
      if (before.text !== after.text) {
        const diff = textDifference(before.text!, after.text!);
        changes.push({
          beforeText: before.text!,
          globalBeforeEnd: offset + diff.beforeEnd,
          globalStart: offset + diff.start,
          localBeforeEnd: diff.beforeEnd,
          localStart: diff.start,
          replacement: diff.replacement,
        });
      }
      offset += before.text!.length;
    } else if (before.isLeaf) offset += before.textContent.length;
    else before.forEach((child, _pos, index) => visit(child, after.child(index)));
  };
  visit(baseline, next);
  if (changes.length !== 1) return null;
  const difference = changes[0]!;
  let sourceStart: number;
  let sourceEnd: number;
  if (logicalOffsetsAligned) {
    const candidates = block.textSpans.filter(
      (candidate) =>
        candidate.direct &&
        difference.globalStart >= candidate.textStart &&
        difference.globalBeforeEnd <= candidate.textEnd,
    );
    // At a boundary between two logical text spans, ProseMirror positions the
    // caret inside the following text node. Prefer that span so an insertion at
    // the start of a nested list item is not appended to the preceding item.
    const span =
      candidates.find((candidate) => candidate.textStart === difference.globalStart) ??
      candidates[0];
    if (!span) return null;
    sourceStart = span.sourceStart + difference.globalStart - span.textStart;
    sourceEnd = span.sourceStart + difference.globalBeforeEnd - span.textStart;
  } else {
    // mdast treats Scient inline atoms as ordinary source text while the rich
    // tree exposes their display label. Patch beside them only when the entire
    // changed text node occurs once in an exact source span. Repeated text is
    // ambiguous and deliberately falls back to block serialization.
    if (difference.beforeText.length === 0) return null;
    const matches: number[] = [];
    for (const span of block.textSpans) {
      if (!span.direct) continue;
      const spanSource = block.source.slice(
        span.sourceStart - block.start,
        span.sourceEnd - block.start,
      );
      let match = spanSource.indexOf(difference.beforeText);
      while (match >= 0) {
        matches.push(span.sourceStart + match);
        match = spanSource.indexOf(difference.beforeText, match + 1);
      }
    }
    if (matches.length !== 1) return null;
    sourceStart = matches[0]! + difference.localStart;
    sourceEnd = matches[0]! + difference.localBeforeEnd;
  }
  const expected = difference.beforeText.slice(difference.localStart, difference.localBeforeEnd);
  if (block.source.slice(sourceStart - block.start, sourceEnd - block.start) !== expected) {
    return null;
  }
  try {
    const patched = applyMarkdownSourcePatches(block.source, [
      {
        start: sourceStart - block.start,
        end: sourceEnd - block.start,
        replacement: difference.replacement,
      },
    ]);
    // A literal keystroke can introduce Markdown syntax. Only reuse a narrow
    // patch when reopening it means exactly the same thing as the live node.
    if (
      hasSamePatchedTableRow(
        block,
        baseline,
        next,
        patched,
        sourceStart - block.start,
        sourceEnd - block.start,
        environment,
      )
    )
      return patched;
    const parsed = parseWithContext(patched, environment);
    return parsed.childCount === 1 && hasSameProjectedContent(parsed.child(0), next)
      ? patched
      : null;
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

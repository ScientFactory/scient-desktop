import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";

import { changedTopLevelBlocksOf, type ChangedTopLevelBlock } from "./changedBlocks";

export interface ScientMarkdownOutlineItem {
  readonly level: number;
  readonly position: number;
  readonly text: string;
}

export interface ScientMarkdownOutlineState {
  readonly items: ReadonlyArray<ScientMarkdownOutlineItem>;
}

const scientMarkdownOutlinePluginKey = new PluginKey<ScientMarkdownOutlineState>(
  "scientMarkdownOutline",
);

function headingText(node: ProseMirrorNode): string {
  // Math has no text of its own; its TeX keeps "Estimating $\beta$" readable.
  return node
    .textBetween(0, node.content.size, "", (leaf) =>
      leaf.type.name === "inline_math"
        ? String(leaf.attrs.tex)
        : (leaf.type.spec.leafText?.(leaf) ?? ""),
    )
    .trim();
}

/** Headings inside `node` (itself included), at document positions from `position`. */
function collectHeadings(
  node: ProseMirrorNode,
  position: number,
  items: ScientMarkdownOutlineItem[],
): void {
  if (node.type.name === "heading") {
    items.push({ level: Number(node.attrs.level), position, text: headingText(node) });
    return;
  }
  // A textblock holds only inline content, so no heading can sit inside it.
  if (node.isTextblock || node.isLeaf) return;
  node.forEach((child, offset) => collectHeadings(child, position + 1 + offset, items));
}

function documentOutline(doc: ProseMirrorNode): ScientMarkdownOutlineState {
  const items: ScientMarkdownOutlineItem[] = [];
  doc.forEach((node, position) => collectHeadings(node, position, items));
  return { items };
}

function sameItems(
  left: ReadonlyArray<ScientMarkdownOutlineItem>,
  right: ReadonlyArray<ScientMarkdownOutlineItem>,
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (a.level !== b.level || a.position !== b.position || a.text !== b.text) return false;
  }
  return true;
}

/**
 * Reads headings again only in the top-level blocks the transaction touched; every other heading
 * keeps its text and level and moves with the mapping. Unchanged results keep the same array, so
 * subscribers can skip work by identity.
 */
function updateOutline(
  transaction: Transaction,
  previous: ScientMarkdownOutlineState,
): ScientMarkdownOutlineState {
  if (!transaction.docChanged) return previous;
  const changed = changedTopLevelBlocksOf(transaction);
  if (changed === null) {
    const rebuilt = documentOutline(transaction.doc);
    return sameItems(rebuilt.items, previous.items) ? previous : rebuilt;
  }
  const items: ScientMarkdownOutlineItem[] = [];
  let blockIndex = 0;
  const pushChangedBefore = (limit: number) => {
    while (blockIndex < changed.length && changed[blockIndex]!.position < limit) {
      const block: ChangedTopLevelBlock = changed[blockIndex]!;
      collectHeadings(block.node, block.position, items);
      blockIndex += 1;
    }
  };
  for (const item of previous.items) {
    const mapped = transaction.mapping.mapResult(item.position, 1);
    if (mapped.deleted) continue;
    pushChangedBefore(mapped.pos + 1);
    // Blocks are sorted and disjoint: only the last one read can hold this heading, and a
    // heading in a touched block was just read from the new document.
    const block = changed[blockIndex - 1];
    if (block && inside(block, mapped.pos)) continue;
    items.push(mapped.pos === item.position ? item : { ...item, position: mapped.pos });
  }
  pushChangedBefore(Number.POSITIVE_INFINITY);
  return sameItems(items, previous.items) ? previous : { items };
}

function inside(block: ChangedTopLevelBlock, position: number): boolean {
  return position >= block.position && position < block.position + block.node.nodeSize;
}

export function scientMarkdownOutlinePlugin(): Plugin<ScientMarkdownOutlineState> {
  return new Plugin<ScientMarkdownOutlineState>({
    key: scientMarkdownOutlinePluginKey,
    state: {
      init: (_config, state) => documentOutline(state.doc),
      apply: (transaction, previous) => updateOutline(transaction, previous),
    },
  });
}

export function scientMarkdownOutlineState(state: EditorState): ScientMarkdownOutlineState {
  return scientMarkdownOutlinePluginKey.getState(state) ?? { items: [] };
}

/** The last outline item at or before `position`, or -1; items are in document order. */
export function scientMarkdownOutlineIndexAt(
  items: ReadonlyArray<ScientMarkdownOutlineItem>,
  position: number,
): number {
  let low = 0;
  let high = items.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (items[middle]!.position <= position) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

/** A fresh outline of `doc`; tests compare the incremental result to it. */
export function buildScientMarkdownOutline(doc: ProseMirrorNode): ScientMarkdownOutlineState {
  return documentOutline(doc);
}

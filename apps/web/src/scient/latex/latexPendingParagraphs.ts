import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { LATEX_PENDING_AT, latexPendingPositions } from "./latexPendingMarks";

/**
 * Which top-level blocks of `doc` are pending: an empty paragraph Enter made, kept in the
 * live editor only, at its place, and written once it has content. Only Enter's mark counts.
 */
function latexPendingParagraphs(doc: ProseMirrorNode): boolean[] {
  const positions = latexPendingPositions(doc);
  const pending: boolean[] = [];
  doc.forEach((_node, offset) => pending.push(positions.has(offset)));
  return pending;
}

/** The content of `doc` to write (`content`, its JSON), without its pending paragraphs. */
export function withoutLatexPendingParagraphs(
  content: JSONContent,
  doc: ProseMirrorNode,
): JSONContent {
  const children = content.content ?? [];
  const pending = latexPendingParagraphs(doc);
  return pending.some(Boolean) && children.length === pending.length
    ? { ...content, content: children.filter((_, index) => !pending[index]) }
    : content;
}

interface ProjectionLike {
  readonly content: JSONContent;
  readonly blocks: readonly { readonly source: string }[];
}

const shownPending = new WeakMap<JSONContent, readonly number[]>();

/**
 * The content to show for `next`: each pending paragraph of `live` stays after the block it
 * followed, found by that block's source nearest its old place, or at the start; one whose
 * block is gone is dropped.
 */
export function withLatexPendingParagraphs(
  next: ProjectionLike,
  live: ProseMirrorNode,
  previous: ProjectionLike,
): JSONContent {
  const pending = latexPendingParagraphs(live);
  if (!pending.some(Boolean)) return next.content;
  const shown = [...(next.content.content ?? [])];
  const places: { after: number; node: JSONContent }[] = [];
  let kept = 0;
  live.forEach((node, _offset, index) => {
    if (!pending[index]) {
      kept++;
      return;
    }
    let after = -1;
    if (kept) {
      const source = previous.blocks[kept - 1]?.source;
      after = -2;
      for (let distance = 0; distance < next.blocks.length && after === -2; distance++)
        for (const candidate of [kept - 1 - distance, kept - 1 + distance])
          if (next.blocks[candidate]?.source === source) {
            after = candidate;
            break;
          }
    }
    if (after > -2) places.push({ after, node: node.toJSON() as JSONContent });
  });
  // Inserted from the end, so each new index is at or before every earlier one.
  const indices: number[] = [];
  for (const { after, node } of places.toReversed()) {
    shown.splice(after + 1, 0, node);
    for (let index = 0; index < indices.length; index++) indices[index]!++;
    indices.push(after + 1);
  }
  const content = { ...next.content, content: shown };
  shownPending.set(content, indices);
  return content;
}

/** Keeps the pending mark on the paragraphs `withLatexPendingParagraphs` put into `shown`. */
export function keepLatexPendingShown(transaction: Transaction, shown: JSONContent) {
  const indices = shownPending.get(shown);
  if (!indices?.length) return transaction;
  const positions: number[] = [];
  transaction.doc.forEach((_node, offset, index) => {
    if (indices.includes(index)) positions.push(offset);
  });
  return transaction.setMeta(LATEX_PENDING_AT, positions);
}

/** A live top-level index as the projection's block index, or -1 for a pending paragraph. */
export function latexProjectionBlockIndex(doc: ProseMirrorNode, index: number): number {
  const pending = latexPendingParagraphs(doc);
  if (pending[index]) return -1;
  return index - pending.slice(0, index).filter(Boolean).length;
}

import type { Node as ProseMirrorNode } from "prosemirror-model";

import { countWords } from "../../writing/documentCounts";

/** Words in each block already counted. Nodes never change, so an edit recounts only its path. */
const blockWords = new WeakMap<ProseMirrorNode, number>();

/**
 * Words in a document, exactly as `countWords(doc.textBetween(0, size, " ", " "))` counts them:
 * blocks are always whitespace-separated there, so a container's count is its children's sum and
 * only text blocks are read. A caret move recounts nothing; typing, one text block and its path.
 */
export function countDocumentWords(node: ProseMirrorNode): number {
  if (node.isLeaf) return 0;
  const known = blockWords.get(node);
  if (known !== undefined) return known;
  let count = 0;
  if (node.isTextblock) count = countWords(node.textBetween(0, node.content.size, " ", " "));
  else
    node.forEach((child) => {
      count += countDocumentWords(child);
    });
  blockWords.set(node, count);
  return count;
}

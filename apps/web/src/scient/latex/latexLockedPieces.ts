import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/**
 * Locked one-command pieces drawn between paragraphs (`\vspace`, `\clearpage`, a block
 * switch, a document command). Like a source box, an arrow key selects one, Backspace or
 * Delete removes exactly its bytes, and copying gives its source.
 */
const SMALL_PIECE_KINDS = new Set([
  "switch",
  "spacing",
  "rule",
  "pagebreak",
  "columnMode",
  "documentCommand",
]);

export function isLatexSmallPiece(node: ProseMirrorNode | null | undefined): boolean {
  return node?.type.name === "latexRichPreview" && SMALL_PIECE_KINDS.has(String(node.attrs.kind));
}

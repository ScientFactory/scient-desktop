import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

const sameShape = (a: ProseMirrorNode, b: ProseMirrorNode): boolean => {
  if (a.type !== b.type || a.childCount !== b.childCount) return false;
  if (a.isText) return a.text === b.text && a.sameMarkup(b);
  if (!a.sameMarkup(b) && !(a.isTextblock && !a.content.size)) return false;
  for (let index = 0; index < a.childCount; index++)
    if (!sameShape(a.child(index), b.child(index))) return false;
  return true;
};

/**
 * Whether `tr` only resets attributes of empty textblocks, keeping every kind, text and mark:
 * what Tiptap appends after a fully selected document is cleared.
 */
export function isLatexEmptyBlockRemark(tr: Transaction): boolean {
  return tr.docChanged && sameShape(tr.before, tr.doc);
}

import { Extension } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";
import { latexSplitItemPlain } from "./latexExamItemKeys";

/**
 * The spaces after the caret when Enter splits a paragraph between printed text, as a range of
 * the document; null elsewhere. TeX prints no new item's or paragraph's first spaces, so they
 * belong to the split, not to the new part. Spaces before the caret stay the first part's end.
 */
function latexEnterSpaces($from: ResolvedPos): { from: number; to: number } | null {
  const paragraph = $from.parent;
  if (paragraph.type.name !== "paragraph") return null;
  const start = $from.start();
  let after = $from.pos;
  const spaceAt = (pos: number) => {
    const $pos = paragraph.resolve(pos - start);
    const node = $pos.parent.childAfter($pos.parentOffset).node;
    if (!node?.isText || node.marks.length) return false;
    return /^[ \t]$/u.test(paragraph.textBetween(pos - start, pos - start + 1));
  };
  while (after < $from.end() && spaceAt(after)) after++;
  // At an edge Enter does what it always does: nothing printed is on that side.
  if ($from.pos === after || $from.pos === start || after === $from.end()) return null;
  return { from: $from.pos, to: after };
}

/** Enter between words in an item or a top-level paragraph takes the spaces at the split. */
export const LatexEnterSpaces = Extension.create({
  name: "latexEnterSpaces",
  priority: 1001,
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { selection } = editor.state;
        if (!selection.empty) return false;
        const { $from } = selection;
        const inItem = $from.depth >= 2 && $from.node(-1).type.name === "listItem";
        if (!inItem && $from.depth !== 1) return false;
        const spaces = latexEnterSpaces($from);
        if (!spaces) return false;
        // One transaction: a refused split leaves the spaces where they were.
        const chain = editor.chain().command(({ tr }) => {
          tr.delete(spaces.from, spaces.to);
          return true;
        });
        return (
          inItem ? chain.splitListItem("listItem").command(latexSplitItemPlain) : chain.splitBlock()
        ).run();
      },
    };
  },
});

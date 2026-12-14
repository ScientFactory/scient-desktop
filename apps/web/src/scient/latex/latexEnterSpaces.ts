import { Extension } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";

/**
 * The spaces around the caret when Enter splits a paragraph between printed text, as a range
 * of the document; null elsewhere. TeX prints neither a line's last spaces nor a new item's or
 * paragraph's first, so they belong to the split, not to either part.
 */
export function latexEnterSpaces($from: ResolvedPos): { from: number; to: number } | null {
  const paragraph = $from.parent;
  if (paragraph.type.name !== "paragraph") return null;
  const start = $from.start();
  let before = $from.pos;
  let after = $from.pos;
  const spaceAt = (pos: number) => {
    const $pos = paragraph.resolve(pos - start);
    const node = $pos.parent.childAfter($pos.parentOffset).node;
    if (!node?.isText || node.marks.length) return false;
    return /^[ \t]$/u.test(paragraph.textBetween(pos - start, pos - start + 1));
  };
  while (before > start && spaceAt(before - 1)) before--;
  while (after < $from.end() && spaceAt(after)) after++;
  // At an edge Enter does what it always does: nothing printed is on that side.
  if (before === after || before === start || after === $from.end()) return null;
  return { from: before, to: after };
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
        return (inItem ? chain.splitListItem("listItem") : chain.splitBlock()).run();
      },
    };
  },
});

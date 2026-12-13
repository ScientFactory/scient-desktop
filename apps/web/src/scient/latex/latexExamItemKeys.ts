import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";

/** Whether a list item carries its own marker: an exam opener with a title, points, bonus or
 *  correct mark, or an `\item[X]` label. */
export function latexItemCarriesMarker(item: ProseMirrorNode): boolean {
  return (
    item.type.name === "listItem" &&
    (typeof item.attrs.latexExamItem?.opening === "string" ||
      typeof item.attrs.sourceMeta?.itemSource === "string")
  );
}

/**
 * Whether cutting `from`–`to` would take a marked item out whole: all of its text and the
 * boundary after it. Its marker could not come back with a paste, so such a cut is refused.
 */
export function latexCutDropsItemMarker(doc: ProseMirrorNode, from: number, to: number): boolean {
  let drops = false;
  doc.nodesBetween(from, to, (node, position) => {
    if (drops) return false;
    if (latexItemCarriesMarker(node) && from <= position + 2 && to >= position + node.nodeSize)
      drops = true;
    return !drops;
  });
  return drops;
}

/**
 * Enter at the very start of a marked item makes a plain empty item before it: the marker
 * stays with the text it belongs to, as it does in the source.
 */
export const LatexExamItemEnter = Extension.create({
  name: "latexExamItemEnter",
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { selection, schema } = editor.state;
        const { $from } = selection;
        if (!selection.empty || $from.parentOffset !== 0 || $from.depth < 2) return false;
        const item = $from.node(-1);
        if (
          !latexItemCarriesMarker(item) ||
          $from.index(-1) !== 0 ||
          item.textContent === "" ||
          !schema.nodes.listItem ||
          !schema.nodes.paragraph
        )
          return false;
        const at = $from.before(-1);
        const blank = schema.nodes.listItem.create(null, schema.nodes.paragraph.create());
        const tr = editor.state.tr.insert(at, blank);
        tr.setSelection(TextSelection.create(tr.doc, $from.pos + blank.nodeSize));
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});

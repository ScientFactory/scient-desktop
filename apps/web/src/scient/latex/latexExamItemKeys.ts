import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";

/** Whether a list item carries its own marker: an exam opener with a title, points, bonus or
 *  correct mark, or an `\item[X]` label. */
function latexItemCarriesMarker(item: ProseMirrorNode): boolean {
  return (
    item.type.name === "listItem" &&
    (typeof item.attrs.latexExamItem?.opening === "string" ||
      typeof item.attrs.sourceMeta?.itemSource === "string")
  );
}

/** After a split, the item holding the caret is the new part: a plain item, with no label. */
export function latexSplitItemPlain({ tr }: { readonly tr: Transaction }): boolean {
  if (!tr.docChanged || tr.selection.$from.depth < 2) return true;
  const $caret = tr.selection.$from;
  const item = $caret.node(-1);
  if (item.type.name !== "listItem" || item.attrs.sourceMeta?.itemSource === undefined) return true;
  const { itemSource: _source, itemLabel: _label, ...meta } = item.attrs.sourceMeta;
  tr.setNodeAttribute($caret.before(-1), "sourceMeta", meta);
  return true;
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
        // The part after a split is a new plain item: the label stays with the part before.
        if (
          $from.depth >= 2 &&
          !($from.parentOffset === 0 && $from.index(-1) === 0) &&
          typeof $from.node(-1).attrs.sourceMeta?.itemSource === "string"
        )
          return editor.chain().splitListItem("listItem").command(latexSplitItemPlain).run();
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

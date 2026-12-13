import { Extension } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection, type EditorState } from "@tiptap/pm/state";
import { isLatexBodyDefinition } from "./latexVisualDocument";

/** The locked neighbour Backspace (-1) or Delete (1) would remove from an empty selection. */
function lockedNeighbour(state: EditorState, direction: -1 | 1): number | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const $at = selection.$from;
  // A body definition is a top-level block next to the caret's paragraph.
  if ($at.depth === 1 && $at.parentOffset === (direction < 0 ? 0 : $at.parent.content.size)) {
    const index = $at.index(0) + direction;
    const block: DocumentNode | null = doc.maybeChild(index);
    if (block && isLatexBodyDefinition(block))
      return direction < 0 ? $at.before(1) - block.nodeSize : $at.after(1);
  }
  return null;
}

/**
 * Locked source never disappears as a side effect of joining or deleting text next to
 * it: Backspace or Delete selects it, and Visual refuses to remove it. Enter on a
 * selected definition shows its source, where it can be changed or deleted.
 */
export const LatexSourcePieceKeys = Extension.create({
  name: "latexSourcePieceKeys",
  priority: 1000,
  addKeyboardShortcuts() {
    const select = (direction: -1 | 1) => () => {
      const position = lockedNeighbour(this.editor.state, direction);
      if (position === null) return false;
      this.editor.view.dispatch(
        this.editor.state.tr.setSelection(NodeSelection.create(this.editor.state.doc, position)),
      );
      return true;
    };
    const reveal = () => {
      const { selection } = this.editor.state;
      if (!(selection instanceof NodeSelection) || !isLatexBodyDefinition(selection.node))
        return false;
      const target = this.editor.view.nodeDOM(selection.from);
      if (!(target instanceof HTMLElement)) return false;
      const box = target.getBoundingClientRect();
      target.dispatchEvent(
        new CustomEvent("scient-latex-reveal-source", {
          bubbles: true,
          detail: { left: box.left, top: box.top },
        }),
      );
      return true;
    };
    return { Backspace: select(-1), Delete: select(1), Enter: reveal };
  },
});

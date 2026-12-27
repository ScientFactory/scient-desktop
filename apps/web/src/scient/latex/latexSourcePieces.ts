import { Extension, type Command, type Editor } from "@tiptap/core";
import { joinBackward, joinForward } from "@tiptap/pm/commands";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  TextSelection,
  type EditorState,
  type Selection,
} from "@tiptap/pm/state";
import { LatexWholeObjectSelection } from "./latexObjectSelection";
import {
  isLatexBodyDefinition,
  isLatexGuardedAtom,
  isLatexLockedAtom,
  LATEX_SOURCE_PIECE,
} from "./latexVisualDocument";
import { isLatexEmptyWrapper } from "./latexBeamer";

/** Sent to a selected piece's chip to open its source. */
export const LATEX_SOURCE_PIECE_EDIT_EVENT = "scient-latex-edit-source-piece";

/** The locked neighbour Backspace (-1) or Delete (1) would remove from an empty selection. */
function lockedNeighbour(state: EditorState, direction: -1 | 1): number | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const $at = selection.$from;
  const inline = direction < 0 ? $at.nodeBefore : $at.nodeAfter;
  if (inline && isLatexLockedAtom(inline))
    return direction < 0 ? $at.pos - inline.nodeSize : $at.pos;
  // A body definition is a top-level block next to the caret's paragraph.
  if ($at.depth === 1 && $at.parentOffset === (direction < 0 ? 0 : $at.parent.content.size)) {
    const index = $at.index(0) + direction;
    const block: DocumentNode | null = doc.maybeChild(index);
    if (block && isLatexBodyDefinition(block))
      return direction < 0 ? $at.before(1) - block.nodeSize : $at.after(1);
  }
  return null;
}

type LatexSourcePieceApply = (position: number, original: string, draft: string) => boolean;
const explicitEdits = new WeakMap<Editor, LatexSourcePieceApply>();

/** Gives the keyboard commands the editor's explicit source edit for one locked atom. */
export function registerLatexSourcePieceApply(editor: Editor, apply: LatexSourcePieceApply) {
  explicitEdits.set(editor, apply);
  return () => {
    if (explicitEdits.get(editor) === apply) explicitEdits.delete(editor);
  };
}

/** The whole block beside the caret's own that joining text over its edge would delete. */
function blockNeighbour({ $from, empty }: Selection, direction: -1 | 1): number | null {
  const text = $from.parent;
  // An empty paragraph goes first, and leaves the block selected.
  if (!empty || !text.isTextblock || !text.content.size) return null;
  if ($from.parentOffset !== (direction < 0 ? 0 : text.content.size)) return null;
  const block = $from.node(-1).maybeChild($from.index(-1) + direction);
  if (!block?.isAtom || !NodeSelection.isSelectable(block)) return null;
  return direction < 0 ? $from.before() - block.nodeSize : $from.after();
}

const selectNeighbour =
  (direction: -1 | 1): Command =>
  ({ tr, dispatch }) => {
    const position = blockNeighbour(tr.selection, direction);
    if (position === null) return false;
    // The whole object: a formula selected this way does not open its field.
    dispatch?.(
      tr.setSelection(new LatexWholeObjectSelection(tr.doc.resolve(position))).scrollIntoView(),
    );
    return true;
  };

/**
 * Backspace and Delete, with any modifier, join through these commands, which delete a table,
 * equation or other whole block beside the text outright. The first press selects it instead.
 */
export const LatexBlockJoin = Extension.create({
  name: "latexBlockJoin",
  addCommands: () => ({
    joinBackward: () => (props) =>
      selectNeighbour(-1)(props) || joinBackward(props.state, props.dispatch),
    joinForward: () => (props) =>
      selectNeighbour(1)(props) || joinForward(props.state, props.dispatch),
  }),
});

/**
 * Locked source never disappears as a side effect of joining or deleting text next to
 * it: Backspace or Delete selects it first. A selected inline piece is then deleted as
 * one explicit source edit, and Enter opens its source. A body definition is never
 * deleted here: Enter shows its source, where it can be changed or deleted.
 */
export const LatexSourcePieceKeys = Extension.create({
  name: "latexSourcePieceKeys",
  priority: 1000,
  addKeyboardShortcuts() {
    const select = (direction: -1 | 1) => () => {
      const { selection } = this.editor.state;
      if (selection instanceof NodeSelection && isLatexEmptyWrapper(selection.node)) {
        // An empty wrapper's bytes are its marks': removing it is an ordinary edit.
        this.editor.view.dispatch(this.editor.state.tr.deleteSelection());
        return true;
      }
      if (selection instanceof NodeSelection && isLatexLockedAtom(selection.node)) {
        // Visual edits refuse to remove locked bytes: only this explicit edit may.
        explicitEdits.get(this.editor)?.(
          selection.from,
          String(selection.node.attrs.raw ?? ""),
          "",
        );
        return true;
      }
      const position = lockedNeighbour(this.editor.state, direction);
      if (position === null) return false;
      this.editor.view.dispatch(
        this.editor.state.tr.setSelection(NodeSelection.create(this.editor.state.doc, position)),
      );
      return true;
    };
    const reveal = () => {
      const { selection } = this.editor.state;
      if (!(selection instanceof NodeSelection)) return false;
      if (isLatexLockedAtom(selection.node)) {
        const target = this.editor.view.nodeDOM(selection.from);
        const chip =
          target instanceof HTMLElement ? target.querySelector("[data-source-piece-chip]") : null;
        chip?.dispatchEvent(new CustomEvent(LATEX_SOURCE_PIECE_EDIT_EVENT));
        if (chip || selection.node.attrs.name === LATEX_SOURCE_PIECE) return true;
      }
      // Calls without a field still reveal source and never split around it.
      const guarded = isLatexGuardedAtom(selection.node);
      if (!guarded && !isLatexBodyDefinition(selection.node)) return false;
      const target = this.editor.view.nodeDOM(selection.from);
      if (!(target instanceof HTMLElement)) return guarded;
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
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            // Removal needs a fresh press: a held key never deletes the atom or block it selected,
            // and a selected body definition is never deleted here.
            keydown: (view, event) => {
              if (event.key !== "Backspace" && event.key !== "Delete") return false;
              const { selection } = view.state;
              if (
                !(selection instanceof NodeSelection) ||
                !(
                  isLatexBodyDefinition(selection.node) ||
                  (event.repeat && (selection.node.isBlock || isLatexLockedAtom(selection.node)))
                )
              )
                return false;
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});

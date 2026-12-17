import { Extension, isTextSelection, resolveFocusPosition } from "@tiptap/core";
import { moveFocus } from "../writing/menuCommand";

/**
 * Tiptap's `focus` command focuses a frame later, so a key typed in between reaches
 * whatever had focus. This replaces it in every LaTeX editor: focus moves through
 * `moveFocus`, after the transaction, in the task that ran the command.
 */
export const LatexFocusNow = Extension.create({
  name: "latexFocusNow",
  priority: 1,
  addCommands() {
    return {
      focus:
        (position = null, options = {}) =>
        ({ editor, view, tr, dispatch }) => {
          const scroll = options.scrollIntoView !== false;
          const focusView = () =>
            moveFocus(
              () =>
                editor.isDestroyed
                  ? null
                  : {
                      dom: view.dom,
                      focus: () => {
                        view.focus();
                        if (scroll) editor.commands.scrollIntoView();
                      },
                    },
              { afterRender: true },
            );
          try {
            if ((view.hasFocus() && position === null) || position === false) return true;
          } catch {
            return false;
          }
          if (dispatch && position === null && !isTextSelection(editor.state.selection)) {
            focusView();
            return true;
          }
          const selection = resolveFocusPosition(tr.doc, position) ?? editor.state.selection;
          if (dispatch) {
            if (!editor.state.selection.eq(selection)) tr.setSelection(selection);
            else if (tr.storedMarks) tr.setStoredMarks(tr.storedMarks);
            focusView();
          }
          return true;
        },
    };
  },
});

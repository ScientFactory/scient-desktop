// Shows what a dictation sounds like so far, muted, after the draft's own text. It is drawn beside
// the document and never part of it, so it is not sent, copied, saved or undone, and typing goes on.
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, Selection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { textDirection } from "../../textDirection";

declare module "@tiptap/core" {
  interface Storage {
    dictationPreview: { text: string };
  }
}

export const DictationPreviewExtension = Extension.create({
  name: "dictationPreview",
  addStorage: () => ({ text: "" }),
  addProseMirrorPlugins() {
    // In storage, since a thread switch replaces the editor state and every plugin's with it.
    const preview = this.storage;
    return [
      new Plugin({ props: { decorations: (state) => previewDecorations(state, preview.text) } }),
    ];
  },
});

function previewDecorations({ doc }: EditorState, text: string): DecorationSet {
  if (!text) return DecorationSet.empty;
  const end = Selection.atEnd(doc).$head;
  const before = end.parent.textBetween(0, end.parentOffset, undefined, " ");
  const decorations = [
    Decoration.widget(
      end.pos,
      (view) => {
        const span = view.dom.ownerDocument.createElement("span");
        span.className = "pointer-events-none select-none text-placeholder";
        span.dataset.dictationPreview = "true";
        // The control announces that it records; a screen reader need not read every guess.
        span.ariaHidden = "true";
        span.dir = "auto";
        span.textContent = before && !/\s$/u.test(before) ? ` ${text}` : text;
        return span;
      },
      { side: 1, key: `dictation-preview:${before === ""}:${text}`, ignoreSelection: true },
    ),
  ];
  // Alone in the composer, it starts on its own language's side.
  if (doc.textContent === "" && end.depth > 0)
    decorations.push(
      Decoration.node(end.before(), end.after(), { dir: textDirection(text) ?? "auto" }),
    );
  return DecorationSet.create(doc, decorations);
}

/** Returns a cleanup for an update that waits until an input method is done composing. */
export function showDictationPreview(editor: Editor, text: string): (() => void) | undefined {
  const { view } = editor;
  if (editor.storage.dictationPreview.text === text) return undefined;
  if (view.composing) {
    const controller = new AbortController();
    // After ProseMirror's own listener, which ends the composition a moment later.
    view.dom.addEventListener(
      "compositionend",
      () => setTimeout(() => controller.signal.aborted || showDictationPreview(editor, text), 50),
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }
  editor.storage.dictationPreview.text = text;
  const { dom } = view;
  const followsEnd = dom.scrollHeight - dom.clientHeight - dom.scrollTop < 8;
  view.dispatch(view.state.tr.setMeta("addToHistory", false));
  if (followsEnd) dom.scrollTop = dom.scrollHeight;
  return undefined;
}

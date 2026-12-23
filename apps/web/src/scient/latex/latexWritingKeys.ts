import { Extension } from "@tiptap/core";
import { latexApostrophePlugin } from "./latexApostrophes";

import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

// Selection may move before selectionchange fires, leaving the gap cursor in
// the previous paragraph. Trust only text endpoints that round-trip here.
function textEndpoint(view: EditorView, node: Node | null, offset: number) {
  if (
    node?.nodeType !== Node.TEXT_NODE ||
    node.parentElement?.closest("[contenteditable]") !== view.dom ||
    !view.dom.contains(node)
  )
    return null;
  try {
    const pos = view.posAtDOM(node, offset);
    const point = view.domAtPos(pos, offset === 0 ? 1 : -1);
    if (point.node !== node || point.offset !== offset) return null;
    const resolved = view.state.doc.resolve(pos);
    if (!resolved.parent.isTextblock) return null;
    const atEnd = offset > 0 && offset === node.textContent?.length;
    const run = atEnd ? resolved.nodeBefore : resolved.parent.maybeChild(resolved.index());
    if (!run?.isText || run.text !== node.textContent) return null;
    if (!atEnd && resolved.textOffset !== offset) return null;
    return pos;
  } catch {
    return null;
  }
}

function syncBeforeMotion(view: EditorView, event: KeyboardEvent) {
  if (
    !/^(?:ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|Backspace|Delete|Enter|Tab)$/u.test(
      event.key,
    ) ||
    event.defaultPrevented ||
    event.isComposing ||
    view.composing ||
    !view.editable ||
    event.target !== view.dom ||
    !view.hasFocus() ||
    view.dom.hasAttribute("data-latex-loading")
  )
    return false;
  const live = view.dom.ownerDocument.getSelection();
  if (!live || live.rangeCount !== 1) return false;
  // Hidden selections (including a gap between blocks) can leave the native
  // caret in the previous text node. It must not undo the last arrow key.
  if (live.isCollapsed && !view.state.selection.visible) return false;
  const anchor = textEndpoint(view, live.anchorNode, live.anchorOffset);
  if (anchor === null) return false;
  const head = live.isCollapsed ? anchor : textEndpoint(view, live.focusNode, live.focusOffset);
  if (head === null) return false;
  const { state } = view;
  if (state.selection.anchor !== anchor || state.selection.head !== head) {
    const selection = TextSelection.create(state.doc, anchor, head);
    view.dispatch(state.tr.setSelection(selection).setMeta("addToHistory", false));
  }
  return false;
}

// The shared capture dispatcher owns configurable formatting in prose and cells.
// Consume fixed bindings here so disabled/remapped commands cannot fall through.
export const LatexWritingKeys = Extension.create({
  name: "sharedWritingKeys",
  priority: 1000,
  addKeyboardShortcuts() {
    // StarterKit's Underline binds Mod-u and Mod-U to `\underline`; Scient writes `\uline`.
    return {
      "Mod-b": () => true,
      "Mod-i": () => true,
      "Mod-e": () => true,
      "Mod-u": () => true,
      "Mod-U": () => true,
    };
  },
  // A typed `'` in prose is the apostrophe TeX prints, in the document and in every field.
  addProseMirrorPlugins() {
    return [
      new Plugin({ props: { handleDOMEvents: { keydown: syncBeforeMotion } } }),
      latexApostrophePlugin(),
    ];
  },
});

import { Extension } from "@tiptap/core";
import { latexApostrophePlugin } from "./latexApostrophes";

import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

// Selection may move before selectionchange fires, leaving the gap cursor in
// the previous paragraph. Trust only endpoints that round-trip here.
function textEndpoint(view: EditorView, node: Node | null, offset: number) {
  if (!node || !view.dom.contains(node)) return null;
  const element = node instanceof Element ? node : node.parentElement;
  if (element?.closest("[contenteditable]") !== view.dom) return null;
  try {
    const pos = view.posAtDOM(node, offset);
    const point = view.domAtPos(pos, offset === 0 ? 1 : -1);
    if (point.node !== node || point.offset !== offset) return null;
    const resolved = view.state.doc.resolve(pos);
    if (!resolved.parent.isTextblock) return null;
    // An empty paragraph has a browser caret on the block itself, before
    // its trailing break. Undo must return there just as for a text node.
    if (node.nodeType !== Node.TEXT_NODE) {
      return offset === 0 &&
        resolved.parent.content.size === 0 &&
        view.nodeDOM(resolved.before()) === node
        ? pos
        : null;
    }
    const atEnd = offset > 0 && offset === node.textContent?.length;
    const run = atEnd ? resolved.nodeBefore : resolved.parent.maybeChild(resolved.index());
    if (!run?.isText || run.text !== node.textContent) return null;
    if (!atEnd && resolved.textOffset !== offset) return null;
    return pos;
  } catch {
    return null;
  }
}

// Native typing already lands at the clicked caret. History also needs that
// caret before the edit, or Undo can send the next key to the previous block.
function syncBeforeInput(view: EditorView, event: KeyboardEvent | InputEvent) {
  if (
    ("key" in event
      ? !/^(?:ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|Backspace|Delete|Enter|Tab)$/u.test(
          event.key,
        )
      : event.inputType !== "insertText") ||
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

/**
 * Command+Left or Right (a Mac's Home and End) at the edge of the caret's paragraph has nowhere
 * to go. ProseMirror moves any horizontal arrow there on to the next block and selects it, so the
 * next letter would replace it.
 */
function stayAtLineEdge(view: EditorView, event: KeyboardEvent) {
  const direction = { ArrowLeft: "left", ArrowRight: "right" } as const;
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing)
    return false;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
  const { selection } = view.state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  return view.endOfTextblock(direction[event.key]);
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
      new Plugin({
        props: {
          handleDOMEvents: { keydown: syncBeforeInput, beforeinput: syncBeforeInput },
          handleKeyDown: stayAtLineEdge,
        },
      }),
      latexApostrophePlugin(),
    ];
  },
});

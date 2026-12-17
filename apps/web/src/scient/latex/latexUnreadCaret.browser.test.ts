// A key moves the browser's caret; ProseMirror reads the move from the next
// "selectionchange". Visual's paging and previews update the view at any time, so an
// update can land in between. The patched prosemirror-view keeps the moved caret.
import { Editor, Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { expect, it } from "vite-plus/test";
import { ARROW_LEFT, batch, typing } from "./latexCdpInput.testkit";

const pass = new PluginKey<number>("pass");
/** Redraws the paragraph's attributes on every pass, as a paging pass does. */
const Passes = Extension.create({
  name: "passes",
  addProseMirrorPlugins: () => [
    new Plugin({
      key: pass,
      state: {
        init: () => 0,
        apply: (tr, value) => tr.getMeta(pass) ?? value,
      },
      props: {
        decorations: (state) =>
          DecorationSet.create(state.doc, [
            Decoration.node(0, state.doc.firstChild!.nodeSize, {
              "data-pass": String(pass.getState(state)),
            }),
          ]),
      },
    }),
  ],
});

/** An editor whose caret is after "abcd"; `using` destroys it. */
function open() {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({ element, extensions: [StarterKit, Passes], content: "<p>abcd</p>" });
  editor.view.focus();
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 5)));
  return Object.assign(editor, {
    [Symbol.dispose]: () => {
      editor.destroy();
      element.remove();
    },
  });
}

/** Runs `update` as ArrowLeft's keyup arrives, before its selection change is read. */
async function arrowThenType(editor: Editor, update: () => void) {
  const view = editor.view;
  const observed: boolean[] = [];
  const keyup = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft") return;
    // The browser has moved the caret, but ProseMirror has not read it yet.
    observed.push(document.getSelection()?.focusOffset === 3 && view.state.selection.head === 5);
    update();
  };
  window.addEventListener("keyup", keyup, true);
  try {
    await batch([...ARROW_LEFT, ...typing("Z")]);
  } finally {
    window.removeEventListener("keyup", keyup, true);
  }
  expect(observed).toEqual([true]);
}

it("keeps a caret a key moved when a paging pass lands before its selection change", async () => {
  using editor = open();
  await arrowThenType(editor, () => editor.view.dispatch(editor.state.tr.setMeta(pass, 1)));
  expect(editor.view.dom.querySelector("p")?.dataset.pass).toBe("1");
  expect(editor.state.doc.textContent).toBe("abcZd");
  await expect.poll(() => editor.state.selection.head).toBe(5);
});

it("still moves the caret where an update in between puts it", async () => {
  using editor = open();
  await arrowThenType(editor, () =>
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)).setMeta(pass, 1),
    ),
  );
  expect(editor.state.doc.textContent).toBe("aZbcd");
});

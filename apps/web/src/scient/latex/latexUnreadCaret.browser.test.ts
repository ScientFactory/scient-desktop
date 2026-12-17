// A key moves the browser's caret; ProseMirror reads the move from the next
// "selectionchange". Visual's paging and previews update the view at any time, so an
// update can land in between. The patched prosemirror-view keeps the moved caret.
import { Editor, Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { describe, expect, it, vi } from "vite-plus/test";
import { ARROW_LEFT, batch, type CdpInput, press, typing } from "./latexCdpInput.testkit";

const SHIFT_ARROW_RIGHT = press("ArrowRight", "ArrowRight", 39, { modifiers: 8 });

const pass = new PluginKey<number>("pass");
/**
 * Redraws on every pass, as a paging pass does: the paragraph's attributes, and with
 * `inline`, a span around its first four characters, which moves the text the caret is in.
 */
const passes = (inline: boolean) =>
  Extension.create({
    name: "passes",
    addProseMirrorPlugins: () => [
      new Plugin({
        key: pass,
        state: {
          init: () => 0,
          apply: (tr, value) => tr.getMeta(pass) ?? value,
        },
        props: {
          decorations: (state) => {
            const count = pass.getState(state)!;
            return DecorationSet.create(state.doc, [
              Decoration.node(0, state.doc.firstChild!.nodeSize, { "data-pass": String(count) }),
              ...(inline && count ? [Decoration.inline(1, 5, { class: "line" })] : []),
            ]);
          },
        },
      }),
    ],
  });

interface Observed {
  readonly domObserver: { readonly currentSelection: { eq(selection: Selection): boolean } };
}

/**
 * An editor with `selection` in `content`, focused and done with the timers focusing
 * starts: ProseMirror writes its selection again shortly after gaining focus.
 */
async function open(content: string, selection: [number, number], inline: boolean) {
  const timers: Promise<void>[] = [];
  const schedule = window.setTimeout.bind(window);
  const spy = vi.spyOn(window, "setTimeout").mockImplementation(((
    run: () => void,
    delay?: number,
  ) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    timers.push(promise);
    return schedule(() => {
      run();
      resolve();
    }, delay);
  }) as typeof window.setTimeout);
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({ element, extensions: [StarterKit, passes(inline)], content });
  editor.view.focus();
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, ...selection)),
  );
  spy.mockRestore();
  expect(timers.length).toBeGreaterThan(0);
  await Promise.all(timers);
  return Object.assign(editor, {
    [Symbol.dispose]: () => {
      editor.destroy();
      element.remove();
    },
  });
}

/**
 * Presses `key`, runs `update` inside the selection change it causes, before ProseMirror
 * reads that change, then types "Z".
 */
async function keyThenType(editor: Editor, key: CdpInput[], update: () => void) {
  const view = editor.view;
  const observer = (view as unknown as Observed).domObserver;
  let updated = false;
  const changed = () => {
    if (updated || observer.currentSelection.eq(document.getSelection()!)) return;
    updated = true;
    update();
  };
  document.addEventListener("selectionchange", changed);
  try {
    // Focusing registers ProseMirror's own listener again, after this one.
    view.focus();
    await batch(key);
    await expect.poll(() => updated).toBe(true);
  } finally {
    document.removeEventListener("selectionchange", changed);
  }
  await batch(typing("Z"));
}

describe.each([false, true])("with text redrawn around it: %s", (inline) => {
  it("keeps a caret a key moved when a paging pass lands before its selection change", async () => {
    using editor = await open("<p>abcd</p>", [5, 5], inline);
    await keyThenType(editor, ARROW_LEFT, () =>
      editor.view.dispatch(editor.state.tr.setMeta(pass, 1)),
    );
    expect(editor.view.dom.querySelector("p")?.dataset.pass).toBe("1");
    await expect.poll(() => editor.state.doc.textContent).toBe("abcZd");
    expect(editor.state.selection.head).toBe(5);
  });

  it("keeps a selection a key extended, so typing replaces only it", async () => {
    using editor = await open("<p>abcdefgh</p>", [3, 5], inline);
    await keyThenType(editor, SHIFT_ARROW_RIGHT, () =>
      editor.view.dispatch(editor.state.tr.setMeta(pass, 1)),
    );
    await expect.poll(() => editor.state.doc.textContent).toBe("abZfgh");
  });

  it("still moves the caret where an update in between puts it", async () => {
    using editor = await open("<p>abcd</p>", [5, 5], inline);
    await keyThenType(editor, ARROW_LEFT, () =>
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)).setMeta(pass, 1),
      ),
    );
    await expect.poll(() => editor.state.doc.textContent).toBe("aZbcd");
  });
});

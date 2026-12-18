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
 * An editor with `selection` in `content`, focused and, unless `focusing` is "pending",
 * done with the timers focusing starts: ProseMirror writes its selection again shortly
 * after gaining focus.
 */
async function open(
  content: string,
  selection: [number, number],
  inline: boolean,
  focusing: "done" | "pending" = "done",
) {
  const timers: Promise<void>[] = [];
  let finishFocus: (() => void) | undefined;
  const schedule = window.setTimeout.bind(window);
  const spy = vi.spyOn(window, "setTimeout").mockImplementation(((
    run: () => void,
    delay?: number,
  ) => {
    // Hold only ProseMirror's focus repair until the key has moved the DOM selection.
    if (focusing === "pending" && delay === 20) {
      finishFocus = run;
      return 0;
    }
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
  if (focusing === "done") await Promise.all(timers);
  return Object.assign(editor, {
    finishFocus,
    [Symbol.dispose]: () => {
      editor.destroy();
      element.remove();
    },
  });
}

/**
 * Presses `key` and runs `update` inside the selection change it causes, before
 * ProseMirror reads that change. Once that update is done, ProseMirror must hold
 * `expected`, the selection the key made. Then `typed` arrives: after ProseMirror's
 * selection settles, or with "at once", without waiting.
 */
async function keyThenType(
  editor: Editor,
  key: CdpInput[],
  update: () => void,
  expected: [number, number],
  typed: CdpInput[] = typing("Z"),
  timing: "settled" | "at once" = "settled",
) {
  const view = editor.view;
  const observer = (view as unknown as Observed).domObserver;
  let updated = false;
  let held: number[] = [];
  const read = () => [editor.state.selection.anchor, editor.state.selection.head];
  const changed = () => {
    if (updated || observer.currentSelection.eq(document.getSelection()!)) return;
    updated = true;
    update();
    // However late the next input arrives, the update's own work is done by now.
    queueMicrotask(() => {
      held = read();
    });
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
  await expect.poll(() => held).toEqual(expected);
  if (timing === "settled") await expect.poll(read).toEqual(expected);
  await batch(typed);
}

const redraw = (editor: Editor, count: number) => () =>
  editor.view.dispatch(editor.state.tr.setMeta(pass, count));

describe.each([false, true])("with text redrawn around it: %s", (inline) => {
  it("keeps a caret a key moved when a paging pass lands before its selection change", async () => {
    using editor = await open("<p>abcd</p>", [5, 5], inline);
    await keyThenType(editor, ARROW_LEFT, redraw(editor, 1), [4, 4]);
    expect(editor.view.dom.querySelector("p")?.dataset.pass).toBe("1");
    await expect.poll(() => editor.state.doc.textContent).toBe("abcZd");
    expect(editor.state.selection.head).toBe(5);
  });

  it.each([
    { start: 5, text: "abcZd" },
    // ProseMirror also treats a move to the start as a possible browser focus reset.
    { start: 2, text: "Zabcd" },
  ])(
    "keeps a caret a key moved just after the editor gained focus at $start",
    async ({ start, text }) => {
      using editor = await open("<p>abcd</p>", [start, start], inline, "pending");
      const finishFocus = editor.finishFocus;
      if (!finishFocus) throw new Error("Expected ProseMirror to schedule its focus repair");
      const update = redraw(editor, 1);
      await keyThenType(
        editor,
        ARROW_LEFT,
        () => {
          finishFocus();
          update();
        },
        [start - 1, start - 1],
      );
      await expect.poll(() => editor.state.doc.textContent).toBe(text);
    },
  );

  it("keeps a selection a key extended, so typing replaces only it", async () => {
    using editor = await open("<p>abcdefgh</p>", [3, 5], inline);
    await keyThenType(editor, SHIFT_ARROW_RIGHT, redraw(editor, 1), [3, 6]);
    await expect.poll(() => editor.state.doc.textContent).toBe("abZfgh");
  });

  it("keeps text typed there when the next pass follows at once", async () => {
    using editor = await open("<p>abcd</p>", [5, 5], inline);
    await keyThenType(
      editor,
      ARROW_LEFT,
      redraw(editor, 1),
      [4, 4],
      [{ method: "Input.insertText", event: { text: "XYZ" } }],
      "at once",
    );
    redraw(editor, 2)();
    expect(editor.state.doc.textContent).toBe("abcXYZd");
    await expect.poll(() => editor.view.dom.textContent).toBe("abcXYZd");
  });

  it("still moves the caret where an update in between puts it", async () => {
    using editor = await open("<p>abcd</p>", [5, 5], inline);
    await keyThenType(
      editor,
      ARROW_LEFT,
      () =>
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)).setMeta(pass, 1),
        ),
      [2, 2],
    );
    await expect.poll(() => editor.state.doc.textContent).toBe("aZbcd");
  });
});

/**
 * LaTeX Visual character-style shortcuts: real key events reach the shared shortcut ids, and
 * StarterKit's own Mod+U (which writes `\underline`) never runs.
 */
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { expect, it } from "vite-plus/test";
import { attachShortcutHost } from "../keyboard/host";
import { isMacKeyboard } from "../keyboard/keys";
import { LatexWritingKeys } from "./latexWritingKeys";

/** An editor on a throwaway element; `using` destroys both when the test ends. */
function open(text: string) {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: [StarterKit, LatexWritingKeys],
    content: `<p>${text}</p>`,
  });
  return {
    editor,
    [Symbol.dispose]() {
      editor.destroy();
      element.remove();
    },
  };
}

function press(editor: Editor, key: string, code: string, shiftKey = false) {
  const mac = isMacKeyboard();
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code,
      metaKey: mac,
      ctrlKey: !mac,
      shiftKey,
      bubbles: true,
      cancelable: true,
    }),
  );
}

it("dispatches LaTeX formatting keys and blocks StarterKit underline without a host", () => {
  using fixture = open("alpha beta");
  const { editor } = fixture;
  editor.commands.focus();
  editor.commands.setTextSelection({ from: 1, to: 6 });
  const run: string[] = [];
  const detach = attachShortcutHost(editor.view.dom, ["latex"], {
    capture: true,
    accepts: () => true,
    execute: (id) => {
      run.push(id);
      return true;
    },
  });
  press(editor, "u", "KeyU");
  press(editor, "x", "KeyX", true);
  press(editor, "\\", "Backslash");
  detach();
  expect(run).toEqual(["latex.underline", "latex.strike", "latex.clearFormatting"]);

  // Check each binding separately so a second toggle cannot undo the first.
  press(editor, "u", "KeyU");
  expect(editor.isActive("underline")).toBe(false);
  press(editor, "U", "KeyU", true);
  expect(editor.isActive("underline")).toBe(false);
  expect(run).toHaveLength(3);
});

// Dispatch before the browser delivers selectionchange, as a click and the first
// movement command in one input batch can do. No synthetic key default is needed.
it.each([
  ["ArrowLeft", 6, 6],
  ["ArrowRight", 0, 0],
  ["Home", 11, 11],
  ["End", 9, 3],
  ["Tab", 5, 5],
  ["Backspace", 8, 4],
  ["Delete", 5, 7],
] as const)("publishes both text endpoints before %s runs", (key, anchor, head) => {
  using fixture = open("First</p><p>אבג English");
  const { view } = fixture.editor;
  view.focus();
  const text = view.dom.querySelectorAll("p")[1]!.firstChild!;
  const at = (offset: number) => view.posAtDOM(text, offset);
  const original = view.state.doc;
  document.getSelection()!.setBaseAndExtent(text, anchor, text, head);
  const ev = new KeyboardEvent("selectionprobe", { key, bubbles: true, cancelable: true });
  view.dom.dispatchEvent(ev);
  // Observe the input plugin directly, before any keymap or native default.
  view.someProp("handleDOMEvents", (events) => events.keydown?.(view, ev) || false);
  expect(view.state.selection.anchor).toBe(at(anchor));
  expect(view.state.selection.head).toBe(at(head));
  expect(view.state.doc).toBe(original);
  expect(ev.defaultPrevented).toBe(false);
});

it("returns to the clicked paragraph on Undo when typing beats selectionchange", () => {
  using fixture = open("First</p><p>second");
  const { editor } = fixture;
  const { view } = editor;
  view.focus();
  const text = view.dom.querySelectorAll("p")[1]!.firstChild!;
  const caret = view.posAtDOM(text, 3);
  document.getSelection()!.collapse(text, 3);
  // The browser inserts at its own caret even if the editor still points at First.
  view.dom.dispatchEvent(
    new InputEvent("beforeinput", { inputType: "insertText", data: "Z", bubbles: true }),
  );
  view.dispatch(view.state.tr.insertText("Z", caret, caret));
  expect(editor.commands.undo()).toBe(true);
  expect(view.state.selection.head).toBe(caret);
  view.dispatch(view.state.tr.insertText("Q"));
  expect(view.state.doc.lastChild?.textContent).toBe("secQond");
});

it("does not adopt composition, stale text or another input's selection", () => {
  using fixture = open("First</p><p>second");
  const { view } = fixture.editor;
  view.focus();
  const text = view.dom.querySelectorAll("p")[1]!.firstChild!;
  const selection = view.state.selection;
  const key = (isComposing = false) => {
    const ev = new KeyboardEvent("selectionprobe", { key: "Home", isComposing, bubbles: true });
    view.dom.dispatchEvent(ev);
    view.someProp("handleDOMEvents", (events) => events.keydown?.(view, ev) || false);
    expect(view.state.selection).toEqual(selection);
  };
  document.getSelection()!.collapse(text, 3);
  key(true);
  text.textContent = "changed";
  document.getSelection()!.collapse(text, 3);
  key();
  text.textContent = "second";
  using other = open("elsewhere");
  other.editor.view.focus();
  key();
});

// ProseMirror moves a horizontal arrow at a paragraph's edge to the next block whatever the
// modifiers, so Command+arrow (the Mac's Home and End) selected the block the next letter replaced.
it.each([
  ["ArrowRight", 39, "end"],
  ["ArrowLeft", 37, "start"],
] as const)("Command+%s at a paragraph's own edge stays there", (key, keyCode, edge) => {
  using fixture = open("First</p><hr><p>Last");
  const { editor } = fixture;
  editor.view.focus();
  const press = (at: number) => {
    editor.commands.setTextSelection(at);
    const event = new KeyboardEvent("keydown", {
      key,
      keyCode,
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const at = edge === "end" ? 6 : 9;
  expect(press(at)).toBe(true);
  expect(editor.state.selection.toJSON()).toEqual({ type: "text", anchor: at, head: at });
  // Within the line the key stays the browser's.
  expect(press(edge === "end" ? 3 : 11)).toBe(false);
});

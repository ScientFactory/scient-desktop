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

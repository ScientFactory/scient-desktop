/**
 * LaTeX Visual character-style shortcuts: real key events reach the shared shortcut ids, and
 * StarterKit's own Mod+U (which writes `\underline`) never runs.
 */
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vite-plus/test";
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

describe("LaTeX character-style shortcuts", () => {
  it("Mod+U, Mod+Shift+X and Mod+\\ reach underline, strike and clear formatting", () => {
    using fixture = open("alpha beta");
    const { editor } = fixture;
    const run: string[] = [];
    // Capture, as LatexVisualEditor attaches it: the host sees the key before ProseMirror.
    const detach = attachShortcutHost(editor.view.dom, ["latex"], {
      capture: true,
      accepts: () => true,
      execute: (id) => {
        run.push(id);
        return true;
      },
    });
    editor.commands.focus();
    editor.commands.setTextSelection({ from: 1, to: 6 });
    press(editor, "u", "KeyU");
    press(editor, "x", "KeyX", true);
    press(editor, "\\", "Backslash");
    detach();
    expect(run).toEqual(["latex.underline", "latex.strike", "latex.clearFormatting"]);
  });

  it("consumes StarterKit's Mod+U, so it never writes \\underline", () => {
    using fixture = open("alpha beta");
    const { editor } = fixture;
    editor.commands.focus();
    editor.commands.setTextSelection({ from: 1, to: 6 });
    press(editor, "u", "KeyU");
    press(editor, "U", "KeyU", true);
    expect(editor.isActive("underline")).toBe(false);
  });
});

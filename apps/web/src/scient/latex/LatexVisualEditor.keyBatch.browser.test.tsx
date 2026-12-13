import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp } from "vitest/browser";

import { act, render } from "../../../test/render";
import { LatexVisualEditor } from "./LatexVisualEditor";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "key-batch";
const SOURCE = String.raw`\documentclass{article}
\begin{document}
Alpha Gamma.

Delta.
\end{document}
`;

async function mount(source = SOURCE) {
  const shown = { source };
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    return (
      <LatexVisualEditor
        draftKey={KEY}
        fileRevision="r1"
        source={value}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const outcome = owner.edit(request);
          if (outcome.accepted) {
            shown.source = outcome.snapshot.source;
            setValue(outcome.snapshot.source);
          }
          return outcome;
        }}
      />
    );
  }
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1000px;height:800px";
  document.body.append(container);
  const screen = await render(<Harness />, { container, router: false });
  let editor: Editor | null = null;
  await expect
    .poll(() => {
      editor = readMountedLatexVisualTestEditor(screen.container);
      return !!editor && editor.view.dom.dataset.latexLoading === undefined;
    })
    .toBe(true);
  return {
    editor: editor!,
    shown,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      clearVisualDraft(KEY);
      clearTypingDraft(KEY);
    },
  };
}

/** Puts the caret `offset` characters into the paragraph that starts with `text`. */
async function caretIn(editor: Editor, text: string, offset: number) {
  let at = -1;
  editor.state.doc.descendants((node, position) => {
    if (at < 0 && node.type.name === "paragraph" && node.textContent.startsWith(text))
      at = position + 1 + offset;
    return at < 0;
  });
  await act(() => {
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
    editor.view.focus();
  });
  await expect.poll(() => editor.view.hasFocus()).toBe(true);
}

const paragraphs = (editor: Editor) => {
  const texts: string[] = [];
  editor.state.doc.forEach((node) => {
    if (node.type.name === "paragraph") texts.push(node.textContent);
  });
  return texts;
};

interface KeyEvent {
  readonly type: "keyDown" | "keyUp";
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
  readonly text?: string;
}
const press = (key: string, code: string, keyCode: number, text?: string): KeyEvent[] => [
  { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, ...(text ? { text } : {}) },
  { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode },
];
const ENTER = press("Enter", "Enter", 13, "\r");
const BACKSPACE = press("Backspace", "Backspace", 8);
const MID = [
  press("M", "KeyM", 77, "M"),
  press("i", "KeyI", 73, "i"),
  press("d", "KeyD", 68, "d"),
].flat();

/** Sends every event at once, as a fast typist's keys reach the page. */
const batch = (events: readonly KeyEvent[]) =>
  Promise.all(events.map((event) => cdp().send("Input.dispatchKeyEvent", event)));

const LIST = String.raw`\documentclass{article}
\begin{document}
\begin{enumerate}
\item Alpha
\item Beta
\end{enumerate}
\end{document}
`;

const items = (editor: Editor) => {
  const texts: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "listItem") texts.push(node.textContent);
    return true;
  });
  return texts;
};

// The next key comes in the same batch as Enter or Backspace, before any frame.
// Before, a letter typed into Enter's new block left the caret before it: "idM".
describe("a key in the same batch as Enter or Backspace", () => {
  it("types after Enter's split in the middle of a line", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await caretIn(mounted.editor, "Alpha", "Alpha ".length);
    await batch([...ENTER, ...MID]);
    await expect.poll(() => paragraphs(mounted.editor)).toEqual(["Alpha ", "MidGamma.", "Delta."]);
    await expect.poll(() => mounted.shown.source).toContain("Alpha \n\nMidGamma.\n\nDelta.");
  });

  it("types in Enter's new paragraph at a paragraph's end", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await caretIn(mounted.editor, "Alpha", "Alpha Gamma.".length);
    await batch([...ENTER, ...MID]);
    await expect.poll(() => paragraphs(mounted.editor)).toEqual(["Alpha Gamma.", "Mid", "Delta."]);
    await expect.poll(() => mounted.shown.source).toContain("Alpha Gamma.\n\nMid\n\nDelta.");
  });

  it("types after Backspace joins two paragraphs", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await caretIn(mounted.editor, "Delta", 0);
    await batch([...BACKSPACE, ...MID]);
    await expect.poll(() => paragraphs(mounted.editor)).toEqual(["Alpha Gamma.MidDelta."]);
    await expect.poll(() => mounted.shown.source).toContain("Alpha Gamma.MidDelta.");
  });

  it("types in Enter's new list item", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(LIST);
    await caretIn(mounted.editor, "Alpha", "Alpha".length);
    await batch([...ENTER, ...MID]);
    await expect.poll(() => items(mounted.editor)).toEqual(["Alpha", "Mid", "Beta"]);
    await expect
      .poll(() => mounted.shown.source)
      .toContain("\\item Alpha\n\\item Mid\n\\item Beta");
  });

  it("types after a pasted paragraph", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await caretIn(mounted.editor, "Alpha", "Alpha Gamma.".length);
    const data = new DataTransfer();
    data.setData("text/plain", "\n\nOne.");
    const keys = batch(MID);
    mounted.editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    await keys;
    await expect
      .poll(() => paragraphs(mounted.editor))
      .toEqual(["Alpha Gamma.", "One.Mid", "Delta."]);
    await expect.poll(() => mounted.shown.source).toContain("Alpha Gamma.\n\nOne.Mid\n\nDelta.");
  });
});

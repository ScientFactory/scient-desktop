import "../../index.css";
import "./scient-latex.css";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp } from "vitest/browser";

import { act } from "../../../test/render";
import { stubLatexReadingFonts } from "./latexVisualTestOwner";
import { mountVisual } from "./latexVisualBrowser.testkit";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "key-batch";
const SOURCE = String.raw`\documentclass{article}
\begin{document}
Alpha Gamma.

Delta.
\end{document}
`;

async function mount() {
  return mountVisual(KEY, SOURCE, { readiness: "typing" });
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
const BACKSPACE = press("Backspace", "Backspace", 8);
const MID = [
  press("M", "KeyM", 77, "M"),
  press("i", "KeyI", 73, "i"),
  press("d", "KeyD", 68, "d"),
].flat();

/** Sends every event at once, as a fast typist's keys reach the page. */
const batch = (events: readonly KeyEvent[]) =>
  Promise.all(events.map((event) => cdp().send("Input.dispatchKeyEvent", event)));

// The next key comes in the same batch, before any frame. Before, a letter typed into a new
// block left the caret before it: "idM". Enter's bursts are latexEnterBytes.browser.test.tsx's.
describe("a key in the same batch as Backspace or a paste", () => {
  it("types after Backspace joins two paragraphs", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await caretIn(mounted.editor, "Delta", 0);
    await batch([...BACKSPACE, ...MID]);
    await expect.poll(() => paragraphs(mounted.editor)).toEqual(["Alpha Gamma.MidDelta."]);
    await expect.poll(() => mounted.source).toContain("Alpha Gamma.MidDelta.");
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
    await expect.poll(() => mounted.source).toContain("Alpha Gamma.\n\nOne.Mid\n\nDelta.");
  });
});

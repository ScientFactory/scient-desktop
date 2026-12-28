import "../../index.css";
import "./scient-latex.css";
import type { Editor } from "@tiptap/core";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

import { act } from "../../../test/render";
import { readMountedLatexVisualTestEditor, stubLatexReadingFonts } from "./latexVisualTestOwner";
import { caretAfter, mountVisual, SOON } from "./latexVisualBrowser.testkit";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "statement-label";
const SOURCE = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{theorem}{Theorem}
\begin{document}
Before.

\begin{theorem}[First]
Alpha.
\end{theorem}

\begin{theorem}[Second]\label{two}
Beta.
\end{theorem}
\end{document}
`;

/** Places the caret after `anchor` in the document's text and types `keys`. */
async function typeAfter(editor: Editor, anchor: string, keys: string) {
  await act(() => caretAfter(editor, anchor));
  await userEvent.keyboard(keys);
}

// The statement view no longer renders for edits that keep its labels'
// offsets, so a label field must find its label in the live document.
it("edits the body and label after moving a theorem titled Group $C_n$", async () => {
  const title = "Group $C_n$";
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  const source = SOURCE.replace("[Second]", "[" + title + "]");
  await using shown = await mountVisual(KEY, source, { readiness: "typing" });
  const { editor, container } = shown;
  await typeAfter(editor, "Before", "Z");
  await typeAfter(editor, "Beta", "Y");
  await expect.poll(() => shown.source, SOON).toContain("BetaY.");
  expect(shown.source).toContain("BeforeZ.");

  const labelField = () =>
    [
      ...container.querySelectorAll<HTMLInputElement>("[aria-label='Statement reference label']"),
    ].find((input) => input.value === "two");
  await expect.poll(labelField, SOON).toBeDefined();
  const field = labelField()!;
  await userEvent.click(field);
  await act(() => field.select());
  await userEvent.keyboard("{Backspace}");
  await act(() => field.blur());

  await expect.poll(() => shown.source, SOON).not.toContain(String.raw`\label{two}`);
  expect(shown.source).toContain("BeforeZ.");
  expect(shown.source).toContain("BetaY.");
  let labels = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === "latexInlineCommand" && node.attrs.name === "label") labels++;
  });
  expect(labels).toBe(0);

  // The blank slot becomes the leading label. It must see the accepted
  // value before it unmounts, or a later session offers that label again.
  await typeAfter(editor, "BetaY", "X");
  const empty = () =>
    container.querySelector<HTMLTextAreaElement>("[aria-label='Statement reference label']");
  await expect.poll(() => empty()?.value, SOON).toBe("");
  await userEvent.click(empty()!);
  await userEvent.keyboard("second{Enter}");
  await expect.poll(() => shown.source, SOON).toContain("\\label{second}");
  expect(shown.source).toContain("BetaYX.");
  expect(shown.source).toContain("\\begin{theorem}[" + title + "]");
  expect(
    Object.keys(localStorage).filter((key) => key.startsWith("scient.latex.field:" + KEY + ":")),
  ).toEqual([]);
});

// Undo shortens the document one render before a label's view goes away.
it("undoes a new bold paragraph above a labelled theorem", async () => {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  const source = String.raw`\documentclass{article}
\newtheorem{theorem}{Theorem}
\begin{document}
Para alpha.
\begin{itemize}
\item One
\item Two
\end{itemize}
\renewcommand{\arraystretch}{1.3}
\begin{theorem}\label{thm:a}
Statement.
\end{theorem}
\end{document}
`;
  await using shown = await mountVisual(KEY, source, { readiness: "typing" });
  const { editor, container } = shown;
  await typeAfter(editor, "Para alpha.", "{Enter}new");
  // A quick typist's shortcut arrives before the editor has read the selection the browser made.
  const mac = navigator.platform.startsWith("Mac");
  await act(() => {
    const { anchorNode: written } = document.getSelection()!;
    expect(written!.textContent).toBe("new");
    document.getSelection()!.setBaseAndExtent(written!, 3, written!, 0);
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        code: "KeyB",
        ctrlKey: !mac,
        metaKey: mac,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect.poll(() => shown.source, SOON).toContain(String.raw`\textbf{new}`);
  for (let undo = 0; undo < 4 && shown.source !== source; undo++)
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.poll(() => shown.source, SOON).toBe(source);
  expect(readMountedLatexVisualTestEditor(container)).not.toBeNull();
});

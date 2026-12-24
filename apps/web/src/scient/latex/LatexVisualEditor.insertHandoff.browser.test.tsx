import { updateClientSettings } from "../../hooks/useSettings";
import "../../index.css";
import "./scient-latex.css";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { act } from "../../../test/render";
import { stubLatexReadingFonts } from "./latexVisualTestOwner";
import { mountVisual } from "./latexVisualBrowser.testkit";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "insert-handoff";
const SOURCE = String.raw`\documentclass{article}
\begin{document}
Before text after.
\end{document}
`;

async function mount(source = SOURCE) {
  // These commands start in the optional formatting row.
  await updateClientSettings({ formattingRowVisible: true });
  return mountVisual(KEY, source, { readiness: "typing" });
}

/** Selects `text`, the word after "Before". */
async function select(editor: Editor, text: string) {
  const from = 1 + "Before ".length;
  await act(() => {
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, from, from + text.length),
      ),
    );
    editor.view.focus();
  });
}

/** Opens `menu`, walks `submenus`, then accepts `item` with Enter and types at once. */
async function acceptAndType(menu: string, submenus: readonly string[], item: RegExp) {
  await userEvent.click(page.getByRole("button", { name: menu, exact: true }));
  for (const name of submenus) await userEvent.click(page.getByRole("menuitem", { name }));
  await userEvent.hover(page.getByRole("menuitem", { name: item }).first());
  await userEvent.keyboard("{Enter}q");
}

// An inserted object's field takes focus a frame or two after the command,
// while the object stays selected in the document. Before, a key in that
// interval replaced the new object, selected text and all. Every other insert command takes
// its first keys in LatexVisualEditor.activation.browser.test.tsx.
describe("typing right after an insert command", () => {
  it("keeps the selected text and the key in a new footnote", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await select(mounted.editor, "text");
    await acceptAndType("Insert", ["References"], /^Footnote/u);
    // The note's field opens with the caret before the moved text, as when typing later.
    await expect.poll(() => mounted.source).toMatch(/Before \\footnote\{qtext\} after\./u);
  });
});

describe("typing right after a Caption button", () => {
  it("puts the key in a figure's new caption", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
Before.

\begin{figure}\includegraphics{f}\end{figure}
\end{document}
`);
    const { editor } = mounted;
    let figure = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name !== "paragraph") figure = offset;
    });
    await act(() => {
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, figure)),
      );
    });
    const button = page.getByRole("button", { name: "Add figure caption", exact: true });
    await expect.element(button).toBeVisible();
    button.element().focus();
    await userEvent.keyboard("{Enter}q");
    const caption = page.getByRole("textbox", { name: "Figure caption", exact: true });
    await expect.element(caption).toHaveFocus();
    await expect.element(caption).toHaveValue("q");
    // Leaving for another control saves the caption's own bytes and keeps focus there.
    const outside = document.createElement("input");
    outside.setAttribute("aria-label", "Outside");
    document.body.append(outside);
    try {
      await userEvent.click(outside);
      await userEvent.keyboard("Mid");
      await expect
        .poll(() => mounted.source)
        .toContain(String.raw`\begin{figure}\includegraphics{f}\caption{q}\end{figure}`);
      expect(outside.value).toBe("Mid");
      await expect.element(caption).toHaveValue("q");
    } finally {
      outside.remove();
    }
  });
});

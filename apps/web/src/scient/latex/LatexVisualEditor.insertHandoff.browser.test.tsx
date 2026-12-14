import { updateClientSettings } from "../../hooks/useSettings";
import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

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

const KEY = "insert-handoff";
const SOURCE = String.raw`\documentclass{article}
\begin{document}
Before text after.
\end{document}
`;

async function mount(source = SOURCE) {
  // These commands start in the optional formatting row.
  await updateClientSettings({ formattingRowVisible: true });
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

/** Selects `text` in the paragraph, or places the caret after "Before" when `text` is empty. */
async function select(editor: Editor, text: string) {
  const from = 1 + "Before ".length;
  await act(() => {
    editor.view.dispatch(
      editor.state.tr.setSelection(
        text
          ? TextSelection.create(editor.state.doc, from, from + text.length)
          : TextSelection.create(editor.state.doc, from - 1),
      ),
    );
    editor.view.focus();
  });
}

/** Opens `menu`, walks `submenus`, then accepts `item` with Enter and types at once. */
async function acceptAndType(
  menu: string,
  submenus: readonly string[],
  item: RegExp,
  role: "menuitem" | "menuitemradio" = "menuitem",
) {
  await userEvent.click(page.getByRole("button", { name: menu, exact: true }));
  for (const name of submenus) await userEvent.click(page.getByRole("menuitem", { name }));
  await userEvent.hover(page.getByRole(role, { name: item }).first());
  await userEvent.keyboard("{Enter}q");
}

// An inserted object's field takes focus a frame or two after the command,
// while the object stays selected in the document. Before, a key in that
// interval replaced the new object, selected text and all.
describe("typing right after an insert command", () => {
  it("keeps the selected text and the key in a new footnote", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await select(mounted.editor, "text");
    await acceptAndType("Insert", ["References"], /^Footnote/u);
    // The note's field opens with the caret before the moved text, as when typing later.
    await expect.poll(() => mounted.shown.source).toMatch(/Before \\footnote\{qtext\} after\./u);
  });

  it("puts the key in a footnote added at the caret", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await select(mounted.editor, "");
    await acceptAndType("Insert", ["References"], /^Footnote/u);
    await expect.poll(() => mounted.shown.source).toContain(String.raw`Before\footnote{q} text`);
  });

  it("puts the key in a new table's first cell", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await select(mounted.editor, "");
    await acceptAndType("Insert", ["Table"], /^Insert table with/u);
    await expect
      .poll(() => mounted.shown.source)
      .toMatch(/\\begin\{tabular\}[^]*q[^]*\\end\{tabular\}/u);
    expect(mounted.shown.source).toContain("text after.");
  });

  it.each([/^Inline math/u, /^Display math/u])(
    "puts the key in a new formula (%s)",
    async (item) => {
      using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
      await using mounted = await mount();
      await select(mounted.editor, "");
      await acceptAndType("Math", [], item, "menuitemradio");
      await expect.poll(() => mounted.shown.source).toMatch(/(\\\(|\\\[)\s*q\s*(\\\)|\\\])/u);
      expect(mounted.shown.source).toContain("text after.");
    },
  );

  it.each([/^Citation/u, /^Cross-reference/u, /^Link/u])(
    "types the key into a dialog (%s)",
    async (item) => {
      using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
      await using mounted = await mount();
      await select(mounted.editor, "text");
      await acceptAndType("Insert", ["References"], item);
      const field = () => document.activeElement as HTMLInputElement | null;
      await expect.poll(() => field()?.closest("[role=dialog]") && field()?.value).toBe("q");
      expect(mounted.editor.getText()).toContain("Before text after.");
    },
  );

  it("puts the key in a new theorem", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount();
    await select(mounted.editor, "");
    await acceptAndType("Insert", ["Theorems & proofs"], /^Theorem$/u);
    await expect
      .poll(() => mounted.shown.source)
      .toMatch(/\\begin\{theorem\}[^]*q[^]*\\end\{theorem\}/u);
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
        .poll(() => mounted.shown.source)
        .toContain(String.raw`\begin{figure}\includegraphics{f}\caption{q}\end{figure}`);
      expect(outside.value).toBe("Mid");
      await expect.element(caption).toHaveValue("q");
    } finally {
      outside.remove();
    }
  });
});

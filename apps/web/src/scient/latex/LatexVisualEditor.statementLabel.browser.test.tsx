import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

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
  let caret = -1;
  editor.state.doc.descendants((node, position) => {
    if (caret < 0 && node.isText && node.text!.includes(anchor))
      caret = position + node.text!.indexOf(anchor) + anchor.length;
    return caret < 0;
  });
  expect(caret).toBeGreaterThan(0);
  await act(() => {
    editor.commands.setTextSelection(caret);
    editor.view.focus();
  });
  await userEvent.keyboard(keys);
}

// The statement view no longer renders for edits that keep its labels'
// offsets, so a label field must find its label in the live document.
it("clears a theorem's label after an edit above it moved the theorem", async () => {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  const shown = { source: SOURCE };
  function Harness() {
    const [value, setValue] = useState(SOURCE);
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
  await using screen = await render(<Harness />, { container, router: false });
  using _drafts = {
    [Symbol.dispose]: () => {
      clearVisualDraft(KEY);
      clearTypingDraft(KEY);
    },
  };
  let editor: Editor | null = null;
  await expect
    .poll(() => (editor = readMountedLatexVisualTestEditor(screen.container)))
    .not.toBeNull();

  await typeAfter(editor!, "Before", "Z");
  await typeAfter(editor!, "Beta", "Y");
  await expect.poll(() => shown.source).toContain("BetaY.");
  expect(shown.source).toContain("BeforeZ.");

  const labelField = () =>
    [
      ...screen.container.querySelectorAll<HTMLInputElement>(
        "[aria-label='Statement reference label']",
      ),
    ].find((input) => input.value === "two");
  await expect.poll(labelField).toBeDefined();
  const field = labelField()!;
  await userEvent.click(field);
  await act(() => field.select());
  await userEvent.keyboard("{Backspace}");
  await act(() => field.blur());

  await expect.poll(() => shown.source).not.toContain(String.raw`\label{two}`);
  expect(shown.source).toContain("BeforeZ.");
  expect(shown.source).toContain("BetaY.");
  let labels = 0;
  editor!.state.doc.descendants((node) => {
    if (node.type.name === "latexInlineCommand" && node.attrs.name === "label") labels++;
  });
  expect(labels).toBe(0);
});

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

/** The editor over `source`, reporting the source after every accepted edit. */
function Harness({ source, onSource }: { source: string; onSource: (source: string) => void }) {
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
          onSource(outcome.snapshot.source);
          setValue(outcome.snapshot.source);
        }
        return outcome;
      }}
    />
  );
}

// The statement view no longer renders for edits that keep its labels'
// offsets, so a label field must find its label in the live document.
it.each(["Second", "Group $C_n$"])(
  "edits the body and label after moving a theorem titled %s",
  async (title) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const shown = { source: SOURCE.replace("[Second]", "[" + title + "]") };
    const container = document.createElement("div");
    container.style.cssText = "display:flex;flex-direction:column;width:1000px;height:800px";
    document.body.append(container);
    await using screen = await render(
      <Harness source={shown.source} onSource={(next) => (shown.source = next)} />,
      { container, router: false },
    );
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

    // The blank slot becomes the leading label. It must see the accepted
    // value before it unmounts, or a later session offers that label again.
    await typeAfter(editor!, "BetaY", "X");
    const empty = () =>
      screen.container.querySelector<HTMLTextAreaElement>(
        "[aria-label='Statement reference label']",
      );
    await expect.poll(() => empty()?.value).toBe("");
    await userEvent.click(empty()!);
    await userEvent.keyboard("second{Enter}");
    await expect.poll(() => shown.source).toContain("\\label{second}");
    expect(shown.source).toContain("BetaYX.");
    expect(shown.source).toContain("\\begin{theorem}[" + title + "]");
    expect(
      Object.keys(localStorage).filter((key) => key.startsWith("scient.latex.field:" + KEY + ":")),
    ).toEqual([]);
  },
);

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
  const shown = { source };
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1000px;height:800px";
  document.body.append(container);
  await using screen = await render(
    <Harness source={shown.source} onSource={(next) => (shown.source = next)} />,
    { container, router: false },
  );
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

  await typeAfter(editor!, "Para alpha.", "{Enter}new");
  // A quick typist's shortcut arrives before the editor has read the selection the browser made.
  const mac = navigator.platform.startsWith("Mac");
  await act(() => {
    const { anchorNode: written } = document.getSelection()!;
    expect(written!.textContent).toBe("new");
    document.getSelection()!.setBaseAndExtent(written!, 3, written!, 0);
    editor!.view.dom.dispatchEvent(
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
  await expect.poll(() => shown.source).toContain(String.raw`\textbf{new}`);
  for (let undo = 0; undo < 4 && shown.source !== source; undo++)
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.poll(() => shown.source).toBe(source);
  expect(readMountedLatexVisualTestEditor(screen.container)).not.toBeNull();
});

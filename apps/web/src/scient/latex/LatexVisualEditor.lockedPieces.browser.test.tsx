import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-locked-pieces";
let latest = "";

async function mount(stack: AsyncDisposableStack, initial: string, width = 1200) {
  latest = initial;
  clearVisualDraft(draftKey);
  function Harness() {
    const [source, setSource] = useState(initial);
    const owner = useLatexVisualTestOwner(source);
    return (
      <LatexVisualEditor
        sourceSnapshot={owner.snapshot}
        draftKey={draftKey}
        fileRevision="r1"
        source={source}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const result = owner.edit(request);
          if (result.accepted) {
            latest = result.snapshot.source;
            setSource(result.snapshot.source);
          }
          return result;
        }}
      />
    );
  }
  await page.viewport(1400, 900);
  const container = document.createElement("div");
  Object.assign(container.style, { width: `${width}px`, height: "900px" });
  document.body.append(container);
  stack.defer(() => {
    container.remove();
    clearVisualDraft(draftKey);
  });
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  await expect
    .poll(
      () =>
        (
          container.querySelector(".scient-latex-visual-document") as
            | (HTMLElement & { editor?: Editor })
            | null
        )?.editor,
    )
    .toBeTruthy();
  const editor = (
    container.querySelector(".scient-latex-visual-document") as HTMLElement & { editor: Editor }
  ).editor;
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return { editor, container };
}

/** Puts the caret after the first occurrence of `before` in the document text. */
function caretAfter(editor: Editor, before: string) {
  let target = -1;
  editor.state.doc.descendants((node, position) => {
    if (target >= 0 || !node.isText) return target < 0;
    const at = node.text!.indexOf(before);
    if (at >= 0) target = position + at + before.length;
    return false;
  });
  expect(target, before).toBeGreaterThan(0);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, target)),
  );
  editor.view.focus();
}

const doc = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

const pieces = [
  ["\\nocite{*}", "switch"],
  ["\\vspace{1em}", "spacing"],
  ["\\clearpage", "pagebreak"],
  ["\\bibliographystyle{plain}", "documentCommand"],
  ["\\twocolumn", "columnMode"],
] as const;

/** The caret on the paragraph before or after the piece, then the arrow that selects it. */
async function selectPiece(editor: Editor, key: "Backspace" | "Delete") {
  if (key === "Backspace") caretAfter(editor, "Before the piece.");
  else {
    let after = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.textContent === "After the piece.") after = offset + 1;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, after)),
    );
    editor.view.focus();
  }
  await userEvent.keyboard(key === "Backspace" ? "{ArrowDown}" : "{ArrowLeft}");
}

describe.each(pieces)("the small locked piece %s (%s)", (piece, kind) => {
  const original = doc(`Before the piece.\n\n${piece} % kept\n\nAfter the piece.`);

  // After \twocolumn the next paragraph is inside the column layout, so the piece is
  // reached from the paragraph before it.
  it.each(kind === "columnMode" ? (["Backspace"] as const) : (["Backspace", "Delete"] as const))(
    "%s removes exactly its bytes in one Undo step, and a held key never does",
    async (key) => {
      await using stack = new AsyncDisposableStack();
      const { editor } = await mount(stack, original);
      await selectPiece(editor, key);
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      const selected = (editor.state.selection as NodeSelection).node;
      expect(selected.type.name).toBe("latexRichPreview");
      expect(selected.attrs.kind).toBe(kind);
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key, repeat: true, bubbles: true, cancelable: true }),
      );
      expect(latest).toBe(original);
      await userEvent.keyboard(`{${key}}`);
      const own = String(selected.attrs.raw);
      expect(original).toContain(own);
      await vi.waitFor(() => expect(latest).toBe(original.replace(own, "")));
      editor.commands.undo();
      await vi.waitFor(() => expect(latest).toBe(original));
    },
  );

  it("copies its source as text and as the HTML part's text", async () => {
    await using stack = new AsyncDisposableStack();
    const { editor } = await mount(stack, original);
    await selectPiece(editor, "Backspace");
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    const transfer = new DataTransfer();
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
    const own = String((editor.state.selection as NodeSelection).node.attrs.raw).trim();
    expect(own.startsWith(piece)).toBe(true);
    expect(transfer.getData("text/plain")).toBe(own);
    const html = new DOMParser().parseFromString(transfer.getData("text/html"), "text/html");
    expect(html.body.textContent).toBe(own);
  });
});

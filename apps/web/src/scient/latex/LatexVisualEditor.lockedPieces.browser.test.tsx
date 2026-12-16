import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { mountVisual, caretAfter, article as doc } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";

const mount = (source: string) => mountVisual("browser-locked-pieces", source);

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
      await using visual = await mount(original);
      const { editor } = visual;
      await selectPiece(editor, key);
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      const selected = (editor.state.selection as NodeSelection).node;
      expect(selected.type.name).toBe("latexRichPreview");
      expect(selected.attrs.kind).toBe(kind);
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key, repeat: true, bubbles: true, cancelable: true }),
      );
      expect(visual.source).toBe(original);
      await userEvent.keyboard(`{${key}}`);
      const own = String(selected.attrs.raw);
      expect(original).toContain(own);
      await vi.waitFor(() => expect(visual.source).toBe(original.replace(own, "")));
      editor.commands.undo();
      await vi.waitFor(() => expect(visual.source).toBe(original));
    },
  );

  it("copies its source as text and as the HTML part's text", async () => {
    await using visual = await mount(original);
    const { editor } = visual;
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

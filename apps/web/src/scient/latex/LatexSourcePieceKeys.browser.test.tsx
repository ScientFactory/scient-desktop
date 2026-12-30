import { render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

const mocks = vi.hoisted(() => ({ readScientSources: vi.fn(), reveal: vi.fn() }));

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
vi.mock("../sources/client", () => ({ readScientSources: mocks.readScientSources }));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const environmentId = EnvironmentId.make("latex-source-piece-keys");
const SOURCE = String.raw`\documentclass{article}
\usepackage{todonotes}
\newcommand{\zoo}{Z}
\begin{document}
Alpha \zoo. \todo{check this} beta.
\end{document}
`;
let latest = SOURCE;

function Harness() {
  const [source, setSource] = useState(SOURCE);
  const owner = useLatexVisualTestOwner(source);
  return (
    <LatexVisualEditor
      sourceSnapshot={owner.snapshot}
      draftKey="browser-source-piece-keys"
      fileRevision="r1"
      source={source}
      disabled={false}
      environmentId={environmentId}
      cwd="/project"
      onEditingChange={() => {}}
      onOpenSource={() => {}}
      onRevealSource={mocks.reveal}
      resolveSourceOwner={(text, from, to) => ({
        path: "/project/main.tex",
        rootRelativePath: "main.tex",
        source: text,
        baselineSource: text,
        from,
        to,
      })}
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

async function renderHarness(stack: AsyncDisposableStack) {
  latest = SOURCE;
  mocks.reveal.mockReset();
  mocks.readScientSources.mockReset().mockResolvedValue({
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    records: [],
  });
  clearVisualDraft("browser-source-piece-keys");
  await page.viewport(1400, 900);
  const container = document.createElement("div");
  Object.assign(container.style, { width: "1200px", height: "900px" });
  document.body.append(container);
  stack.defer(() => container.remove());
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  const chip = page.getByRole("button", { name: String.raw`LaTeX source \todo{check this}` });
  await expect.element(chip).toBeVisible();
  // Not before it is initialized: opening then puts the caret at the start of the document.
  const editor = await vi.waitFor(() => {
    const mounted = readMountedLatexVisualTestEditor(container);
    expect(mounted).not.toBeNull();
    return mounted!;
  });
  const atoms: Record<string, number> = {};
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === "latexInlineCommand") atoms[String(node.attrs.name)] = position;
  });
  return { editor, piece: atoms.source!, macro: atoms.proseMacro!, chip };
}

const caretAt = (editor: Editor, position: number) => {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, position)),
  );
  editor.view.focus();
};

/** A key the operating system repeats while it is held. */
const held = (editor: Editor, key: "Backspace" | "Delete") =>
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key, repeat: true, bubbles: true, cancelable: true }),
  );

it("never deletes a selected chip with a held Backspace or Delete", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor, piece } = await renderHarness(stack);
  const size = editor.state.doc.nodeAt(piece)!.nodeSize;
  for (const [key, at] of [
    ["Backspace", piece + size],
    ["Delete", piece],
  ] as const) {
    caretAt(editor, at);
    await userEvent.keyboard(`{${key}}`);
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    // ProseMirror handles keys synchronously: a deletion would already be in the document.
    for (let repeat = 0; repeat < 5; repeat++) expect(held(editor, key), key).toBe(false);
    expect(editor.state.doc.nodeAt(piece)?.attrs.name, key).toBe("source");
    expect(latest, key).toBe(SOURCE);
    expect(editor.state.selection, key).toBeInstanceOf(NodeSelection);
  }
  // A fresh press removes it.
  await userEvent.keyboard("{Delete}");
  await vi.waitFor(() => expect(latest).toBe(SOURCE.replace(String.raw`\todo{check this}`, "")));
});

it("shows a selected prose macro's source on Enter instead of splitting the paragraph", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor, macro } = await renderHarness(stack);
  caretAt(editor, macro + editor.state.doc.nodeAt(macro)!.nodeSize);
  await userEvent.keyboard("{Backspace}");
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(mocks.reveal).toHaveBeenCalled());
  const owner = mocks.reveal.mock.calls[0]![0] as { source: string; from: number; to: number };
  expect(owner.source.slice(owner.from, owner.to)).toContain(String.raw`\zoo`);
  expect(latest).toBe(SOURCE);
  expect(editor.state.doc.childCount).toBe(1);
});

it("keeps selection passive on both clicks and opens from the footer", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor, chip } = await renderHarness(stack);
  await chip.click();
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  const field = page.getByRole("textbox", { name: "Selection LaTeX" });
  await expect.element(field).not.toBeInTheDocument();
  await chip.click();
  await expect.element(field).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Edit LaTeX", exact: true }).click();
  await expect.element(field).toBeVisible();
});

it("shows a selected chip's exact source from its footer", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor, chip } = await renderHarness(stack);
  await chip.click();
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  await page.getByRole("button", { name: "Edit LaTeX", exact: true }).click();
  await page.getByRole("button", { name: "Open Source" }).click();
  await vi.waitFor(() => expect(mocks.reveal).toHaveBeenCalled());
  const owner = mocks.reveal.mock.calls[0]![0] as { source: string; from: number; to: number };
  expect(owner.source.slice(owner.from, owner.to)).toBe(String.raw`\todo{check this}`);
  expect(latest).toBe(SOURCE);
});

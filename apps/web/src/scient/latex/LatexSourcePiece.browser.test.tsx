import { render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { isMacPlatform } from "~/lib/utils";

const mocks = vi.hoisted(() => ({ readScientSources: vi.fn() }));

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
vi.mock("../sources/client", () => ({ readScientSources: mocks.readScientSources }));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const environmentId = EnvironmentId.make("latex-source-piece");
const SOURCE = String.raw`\documentclass{article}
\usepackage{todonotes}
\newcommand{\city}[1]{City #1}
\begin{document}
Alpha \todo{check this} beta.

Visit \city{York} again.
\end{document}
`;
let latest = SOURCE;

function Harness() {
  const [source, setSource] = useState(SOURCE);
  const owner = useLatexVisualTestOwner(source);
  return (
    <LatexVisualEditor
      sourceSnapshot={owner.snapshot}
      draftKey="browser-source-piece"
      fileRevision="r1"
      source={source}
      disabled={false}
      environmentId={environmentId}
      cwd="/project"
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

async function renderHarness(stack: AsyncDisposableStack) {
  latest = SOURCE;
  mocks.readScientSources.mockReset().mockResolvedValue({
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    records: [],
  });
  clearVisualDraft("browser-source-piece");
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
  let piece = -1;
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === "latexInlineCommand" && node.attrs.name === "source") piece = position;
  });
  expect(piece).toBeGreaterThan(0);
  return { editor, piece, chip };
}

it("edits one argument through the rendered call and keeps its definition", async () => {
  await using stack = new AsyncDisposableStack();
  await renderHarness(stack);
  const call = page.getByRole("button", { name: String.raw`LaTeX source \city{York}` });
  await expect.element(call).toHaveTextContent("City York");
  await call.click();
  await userEvent.keyboard("{Enter}");
  const field = page.getByRole("textbox", { name: "Selection LaTeX" });
  await expect.element(field).toHaveValue(String.raw`\city{York}`);
  await userEvent.fill(field, String.raw`\city{Bath}`);
  await userEvent.keyboard(
    isMacPlatform(navigator.platform) ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}",
  );
  await vi.waitFor(() => expect(latest).toBe(SOURCE.replace("York", "Bath")));
});

it("opens a selected piece's source with Enter, cancels with Escape and applies explicitly", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor, piece } = await renderHarness(stack);
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, piece)));
  editor.view.focus();
  await userEvent.keyboard("{Enter}");
  const field = page.getByRole("textbox", { name: "Selection LaTeX" });
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveValue(String.raw`\todo{check this}`);

  // Escape discards the draft, writes nothing and returns focus to the piece.
  await userEvent.type(field, "!");
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  expect(latest).toBe(SOURCE);
  expect(editor.view.hasFocus()).toBe(true);
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);

  // Enter in the field is a new line; only Command/Control-Enter applies.
  await userEvent.keyboard("{Enter}");
  await expect.element(field).toHaveFocus();
  await userEvent.fill(field, String.raw`\todo[inline]{done}`);
  await userEvent.keyboard(
    isMacPlatform(navigator.platform) ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}",
  );
  await vi.waitFor(() =>
    expect(latest).toBe(
      SOURCE.replace(String.raw`\todo{check this}`, String.raw`\todo[inline]{done}`),
    ),
  );
  expect(editor.state.selection.empty).toBe(true);
  expect(editor.view.hasFocus()).toBe(true);
});

it("selects a piece on the first Backspace and deletes exactly its source on the second", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor, piece } = await renderHarness(stack);
  const after = piece + editor.state.doc.nodeAt(piece)!.nodeSize;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, after)));
  editor.view.focus();
  await userEvent.keyboard("{Backspace}");
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  expect(latest).toBe(SOURCE);
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() => expect(latest).toBe(SOURCE.replace(String.raw`\todo{check this}`, "")));
});

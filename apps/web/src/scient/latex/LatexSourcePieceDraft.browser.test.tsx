import { render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { isMacPlatform } from "~/lib/utils";
import type * as AfterEditorPaint from "./afterEditorPaint";

const mocks = vi.hoisted(() => ({ readScientSources: vi.fn() }));
/** Work the editor queued for after its next paint, while a test holds that paint back. */
const paint = vi.hoisted(() => ({ held: null as Set<() => void> | null }));

vi.mock("./afterEditorPaint", async (importOriginal) => {
  const original = await importOriginal<typeof AfterEditorPaint>();
  return {
    afterEditorPaint: (callback: () => void) => {
      const { held } = paint;
      if (!held) return original.afterEditorPaint(callback);
      held.add(callback);
      return () => held.delete(callback);
    },
  };
});
vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
vi.mock("../sources/client", () => ({ readScientSources: mocks.readScientSources }));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { readStoredRecovery } from "./visualRecovery";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const KEY = "browser-source-piece-draft";
const environmentId = EnvironmentId.make("latex-source-piece-draft");
const document_ = (body: string) => String.raw`\documentclass{article}
\usepackage{todonotes}
\begin{document}
${body}
\end{document}
`;
const SOURCE = document_(String.raw`Alpha \todo{check this} beta.`);
const OUTSIDE = document_(String.raw`Alpha \todo{outside} beta.`);
let latest = SOURCE;
/** Delivers a source change from outside Visual, as the file owner would. */
const outside: { deliver: (source: string) => void; save: () => void } = {
  deliver: () => {},
  save: () => {},
};
const deliver = (source: string) => outside.deliver(source);

function Harness() {
  const [source, setSource] = useState(SOURCE);
  const [revision, setRevision] = useState("r1");
  const owner = useLatexVisualTestOwner(source);
  useLayoutEffect(() => {
    outside.deliver = (next) => {
      latest = next;
      setSource(next);
    };
    outside.save = () => setRevision("r2");
  }, []);
  return (
    <LatexVisualEditor
      sourceSnapshot={owner.snapshot}
      draftKey={KEY}
      fileRevision={revision}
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
  localStorage.clear();
  mocks.readScientSources.mockReset().mockResolvedValue({
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    records: [],
  });
  clearVisualDraft(KEY);
  await page.viewport(1400, 900);
  const container = document.createElement("div");
  Object.assign(container.style, { width: "1200px", height: "900px" });
  document.body.append(container);
  stack.defer(() => container.remove());
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  await expect.element(page.getByRole("button", { name: /^LaTeX source / })).toBeVisible();
  // Not before it is initialized: opening then puts the caret at the start of the document.
  const editor = await vi.waitFor(() => {
    const mounted = readMountedLatexVisualTestEditor(container);
    expect(mounted).not.toBeNull();
    return mounted!;
  });
  return { editor };
}

/** Selects the chip and opens its field with Enter. */
async function openChip(editor: Editor) {
  let piece = -1;
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === "latexInlineCommand" && node.attrs.name === "source") piece = position;
  });
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, piece)));
  editor.view.focus();
  await userEvent.keyboard("{Enter}");
  const field = page.getByRole("textbox", { name: "Selection LaTeX" });
  await expect.element(field).toHaveFocus();
  return field;
}

/** Visual has taken the outside change; until then Apply still acts on the source before it. */
const outsideChangeTaken = () =>
  expect.element(page.getByText(/^The source changed elsewhere\./u)).toBeVisible();

const applyKeys = () =>
  userEvent.keyboard(
    isMacPlatform(navigator.platform) ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}",
  );

it("never applies a draft over a chip that changed after it was opened", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor } = await renderHarness(stack);
  const field = await openChip(editor);
  await userEvent.fill(field, "draft");
  // Visual counts the draft after its next paint, and then shows an outside change's notice again.
  await expect.element(page.getByText(/Editing draft$/u)).toBeInTheDocument();
  // The review's probe: the chip changes outside, then Apply.
  deliver(OUTSIDE);
  await outsideChangeTaken();
  await applyKeys();
  await expect
    .element(
      page.getByText(
        "The source or its owner changed. Copy this draft before reopening the current selection.",
      ),
    )
    .toBeVisible();
  expect(latest).toBe(OUTSIDE);
  await expect.element(field).toHaveValue("draft");
  // Changing away and back is still a change.
  deliver(SOURCE);
  await outsideChangeTaken();
  await applyKeys();
  expect(latest).toBe(SOURCE);
  await expect.element(field).toHaveValue("draft");
});

it("keeps the reason Apply was refused when the draft is reported late", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor } = await renderHarness(stack);
  const field = await openChip(editor);
  const held = new Set<() => void>();
  paint.held = held;
  stack.defer(() => {
    paint.held = null;
  });
  await userEvent.fill(field, "draft");
  deliver(OUTSIDE);
  await expect.element(page.getByText(/^The source changed elsewhere\./)).toBeVisible();
  await applyKeys();
  const refusal = page
    .getByRole("alert")
    .getByText(
      "The source or its owner changed. Copy this draft before reopening the current selection.",
    );
  await expect.element(refusal).toBeVisible();
  // The paint arrives, and with it the report that a draft is open.
  await expect.element(page.getByText(/Editing draft/)).not.toBeInTheDocument();
  paint.held = null;
  for (const callback of held) callback();
  await expect.element(page.getByText(/Editing draft/)).toBeInTheDocument();
  await expect.element(refusal).toBeVisible();
  await expect.element(field).toHaveValue("draft");
  expect(latest).toBe(OUTSIDE);
});

it("opens a chip with its current source and applies it after a save, also after an outside change and Undo", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor } = await renderHarness(stack);
  deliver(OUTSIDE);
  const outsideChip = page.getByRole("button", { name: String.raw`LaTeX source \todo{outside}` });
  await expect.element(outsideChip).toBeVisible();
  let field = await openChip(editor);
  await expect.element(field).toHaveValue(String.raw`\todo{outside}`);
  await userEvent.fill(field, String.raw`\todo{new}`);
  // An autosave lands while the field is open: the file's revision moves, its text does not.
  outside.save();
  await applyKeys();
  await vi.waitFor(() => expect(latest).toBe(document_(String.raw`Alpha \todo{new} beta.`)));
  await expect.element(field).not.toBeInTheDocument();
  editor.commands.undo();
  await vi.waitFor(() => expect(latest).toBe(OUTSIDE));
  await expect.element(outsideChip).toBeVisible();
  field = await openChip(editor);
  await expect.element(field).toHaveValue(String.raw`\todo{outside}`);
});

it("keeps an unapplied draft when the source changes before its paragraph", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor } = await renderHarness(stack);
  const field = await openChip(editor);
  await userEvent.fill(field, "draft");
  deliver(
    document_(String.raw`Other.

Alpha \todo{check this} beta.`),
  );
  // The draft is still shown, and stored for View and Copy.
  await expect.element(field).toHaveValue("draft");
  expect(readStoredRecovery(KEY)?.text).toBe("draft");
  // Cancel discards it and its stored copy.
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  expect(readStoredRecovery(KEY)).toBeNull();
});

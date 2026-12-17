import { render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const mocks = vi.hoisted(() => ({ readScientSources: vi.fn() }));

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
vi.mock("../sources/client", () => ({ readScientSources: mocks.readScientSources }));

import { Schema } from "@tiptap/pm/model";
import { createVisualTypingJournal } from "./visualTypingJournal";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { checkpointVisualDraft, clearVisualDraft, flushVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const KEY = "browser-recovery-locks";
const environmentId = EnvironmentId.make("latex-recovery-locks");
const document_ = (body: string) => String.raw`\documentclass{article}
\usepackage{todonotes}
\begin{document}
${body}
\end{document}
`;
const SOURCE = document_(String.raw`\newcommand{\zoo}{Z}

Alpha \todo{check this} beta.`);
let latest = SOURCE;

function Harness() {
  const [source, setSource] = useState(SOURCE);
  const owner = useLatexVisualTestOwner(source);
  return (
    <LatexVisualEditor
      sourceSnapshot={owner.snapshot}
      draftKey={KEY}
      fileRevision="r1"
      source={source}
      disabled={false}
      environmentId={environmentId}
      cwd="/project"
      singleFileDocument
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

it("never lets recovered work write over a locked piece or a definition", async () => {
  await using stack = new AsyncDisposableStack();
  localStorage.clear();
  clearVisualDraft(KEY);
  mocks.readScientSources.mockReset().mockResolvedValue({
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    records: [],
  });
  // The review's probe: a draft from an earlier session, before both protected ranges.
  const earlier = document_("Alpha old beta.");
  checkpointVisualDraft(KEY, earlier, "r0");
  expect(flushVisualDraft(KEY)).toBe(true);
  await page.viewport(1400, 900);
  const container = document.createElement("div");
  Object.assign(container.style, { width: "1200px", height: "900px" });
  document.body.append(container);
  stack.defer(() => container.remove());
  stack.defer(() => clearVisualDraft(KEY));
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("button", { name: "Use recovered", exact: true }).click();
  await expect
    .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
    .toBeVisible();
  expect(latest).toBe(SOURCE);
  // The recovered work is still offered for Copy.
  await expect.element(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
});

it("offers retained text even when startup storage stays full", async () => {
  const schema = new Schema({ nodes: { doc: { content: "text*" }, text: {} } });
  const journal = createVisualTypingJournal(KEY);
  await using stack = new AsyncDisposableStack();
  stack.defer(async () => {
    await journal.discard();
  });
  expect(
    await journal.checkpoint("Previous", schema.node("doc", null, schema.text("Keep me"))),
  ).toBe(true);
  using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await page.viewport(1200, 900);
  const { container } = stack.use(await _fixtureRender(<Harness />, { router: false }));
  await page.getByRole("button", { name: "View", exact: true }).click();
  await expect.element(page.getByText("Keep me")).toBeVisible();
  expect(container.querySelector(".tiptap")?.getAttribute("contenteditable")).toBe("false");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect
    .poll(() => container.querySelector(".tiptap")?.getAttribute("contenteditable"))
    .toBe("true");
  expect(latest).toBe(SOURCE);
});

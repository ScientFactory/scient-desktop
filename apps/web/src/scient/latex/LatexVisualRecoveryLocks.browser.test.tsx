import { render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const mocks = vi.hoisted(() => ({ readScientSources: vi.fn() }));

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
vi.mock("../sources/client", () => ({ readScientSources: mocks.readScientSources }));

import { Schema } from "@tiptap/pm/model";
import { indexedDbDocumentInputs } from "../markdownEditor/persistence/documentInputCheckpoint";
import { createVisualTypingJournal } from "./visualTypingJournal";
import { parseTypingDraft } from "./visualTyping";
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
let changeOutside: (source: string) => void = () => {};

function Harness() {
  const [source, setSource] = useState(SOURCE);
  useEffect(() => {
    changeOutside = setSource;
  });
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

const textSchema = new Schema({ nodes: { doc: { content: "text*" }, text: {} } });
const JOURNAL = `latex-visual:${KEY}`;
const tiptap = (container: HTMLElement) =>
  container.querySelector(".tiptap")?.getAttribute("contenteditable");
const fullStorage = () =>
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });

/** A journal holding "Keep me" that the full synchronous store cannot take. */
async function retainedJournal(stack: AsyncDisposableStack) {
  localStorage.clear();
  clearVisualDraft(KEY);
  const journal = createVisualTypingJournal(KEY);
  stack.defer(async () => {
    const left = await indexedDbDocumentInputs.read(JOURNAL);
    if (left) await indexedDbDocumentInputs.replace(JOURNAL, left.checkpoint.token);
    clearVisualDraft(KEY);
    localStorage.clear();
  });
  const doc = textSchema.node("doc", null, textSchema.text("Keep me"));
  expect(await journal.checkpoint("Previous", doc)).toBe(true);
  return doc;
}

const message = (container: HTMLElement) =>
  container.querySelector(".scient-latex-visual-recovery-message")?.textContent;

async function expectJournalOffered(container: HTMLElement) {
  await expect.poll(() => message(container)).toBe("Unsaved text · editing paused");
  await page.getByRole("button", { name: "View", exact: true }).click();
  await expect.element(page.getByText("Keep me")).toBeVisible();
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  expect(tiptap(container)).toBe("false");
}

it("keeps a retained journal offered when the file changes while storage stays full", async () => {
  await using stack = new AsyncDisposableStack();
  await retainedJournal(stack);
  // An earlier save's live copy, which an outside change turns into recovered work.
  checkpointVisualDraft(KEY, SOURCE, "r0");
  expect(flushVisualDraft(KEY)).toBe(true);
  using _full = fullStorage();
  await page.viewport(1200, 900);
  const { container } = stack.use(await _fixtureRender(<Harness />, { router: false }));
  await expectJournalOffered(container);
  changeOutside(document_("Changed outside."));
  await expect.element(page.getByText("Changed outside.")).toBeVisible();
  await expectJournalOffered(container);
  expect((await indexedDbDocumentInputs.read(JOURNAL))?.checkpoint.pending).toBe(true);
});

it("keeps a retained journal ahead of other parked work, which is offered after it", async () => {
  await using stack = new AsyncDisposableStack();
  await retainedJournal(stack);
  checkpointVisualDraft(KEY, SOURCE, "r0");
  expect(flushVisualDraft(KEY)).toBe(true);
  const full = fullStorage();
  await page.viewport(1200, 900);
  const { container } = stack.use(await _fixtureRender(<Harness />, { router: false }));
  await expectJournalOffered(container);
  // Space returns. The outside change parks the earlier save; the journal waits for Retry.
  full.mockRestore();
  changeOutside(document_("Changed outside."));
  await expect.element(page.getByText("Changed outside.")).toBeVisible();
  expect(localStorage.getItem(`scient:latex-visual-draft:recovered:${KEY}`)).toContain("todo");
  await expectJournalOffered(container);
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  // The earlier save is offered next, parked, so editing resumes.
  await expect.poll(() => message(container)).toBe("Unsaved changes");
  await expect.poll(() => tiptap(container)).toBe("true");
  expect(await indexedDbDocumentInputs.read(JOURNAL)).toBeUndefined();
});

it("retries the import once space is freed, keeping the whole formatted copy", async () => {
  await using stack = new AsyncDisposableStack();
  const doc = await retainedJournal(stack);
  const full = fullStorage();
  await page.viewport(1200, 900);
  const { container } = stack.use(await _fixtureRender(<Harness />, { router: false }));
  await expectJournalOffered(container);
  // Still full: nothing is lost and editing stays paused.
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expectJournalOffered(container);
  expect((await indexedDbDocumentInputs.read(JOURNAL))?.checkpoint.pending).toBe(true);
  full.mockRestore();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => message(container)).toBe("Unsaved text");
  await expect.poll(() => tiptap(container)).toBe("true");
  expect(await indexedDbDocumentInputs.read(JOURNAL)).toBeUndefined();
  const parked: { snapshot: string | null }[] = JSON.parse(
    localStorage.getItem(`scient:latex-visual-draft:recovered:${KEY}`) ?? "[]",
  );
  expect(parked).toHaveLength(1);
  expect(parseTypingDraft(parked[0]!.snapshot!)).toEqual({
    baseSource: "Previous",
    content: doc.toJSON(),
  });
  expect(page.getByRole("button", { name: "Retry", exact: true }).query()).toBeNull();
});

it("acts on a retained journal once, however often its actions are pressed", async () => {
  await using stack = new AsyncDisposableStack();
  await retainedJournal(stack);
  using _full = fullStorage();
  await page.viewport(1200, 900);
  const { container } = stack.use(await _fixtureRender(<Harness />, { router: false }));
  await expectJournalOffered(container);
  const replace = vi.spyOn(indexedDbDocumentInputs, "replace");
  const read = vi.spyOn(indexedDbDocumentInputs, "read");
  const row = container.querySelector(".scient-latex-visual-recovery")!;
  const button = (name: string) =>
    [...row.querySelectorAll<HTMLButtonElement>("button[data-wide]")].find(
      (item) => item.textContent === name,
    )!;
  button("Discard").click();
  button("Discard").click();
  button("Retry").click();
  await expect.poll(() => tiptap(container)).toBe("true");
  expect(replace).toHaveBeenCalledTimes(1);
  // Read again once, after the discard, to offer whatever newer copy remains.
  expect(read).toHaveBeenCalledTimes(1);
  expect(await indexedDbDocumentInputs.read(JOURNAL)).toBeUndefined();
});

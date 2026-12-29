import { act, render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import { parseTypingDraft, typingDraftIdentity } from "./visualTyping";
import { LatexVisualRecoveryBar } from "./LatexVisualRecovery";
import { LatexVisualEditor } from "./LatexVisualEditor";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import {
  checkpointVisualDraft,
  clearVisualDraft,
  flushVisualDraft,
  readPersistedVisualDraft,
} from "./visualDrafts";
import { readStoredRecovery } from "./visualRecovery";
import "../../index.css";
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

function Harness({ opens = SOURCE, twins = false }: { opens?: string; twins?: boolean }) {
  const [source, setSource] = useState(opens);
  useEffect(() => {
    changeOutside = setSource;
  });
  const owner = useLatexVisualTestOwner(source);
  const pane = (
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
  return twins ? (
    <>
      <div data-recovery-pane>{pane}</div>
      <div data-recovery-pane>{pane}</div>
    </>
  ) : (
    pane
  );
}

// SCIENT-FORK:START
it("requires a new comparison before choosing after an outside revision", async () => {
  await using stack = new AsyncDisposableStack();
  const container = document.body.appendChild(document.createElement("div"));
  // Like the editor footer, the recovery panel opens upwards from this slot.
  container.style.cssText = "position:fixed;inset:auto 0 0";
  stack.defer(() => container.remove());
  const apply = vi.fn(() => true);
  const discard = vi.fn();
  const render = (current: string) => (
    <LatexVisualRecoveryBar
      recovery={{
        origin: "source",
        source: "draft",
        text: "draft",
        parked: true,
        identity: "draft-a",
        baseRevision: "r0",
      }}
      currentSource={current}
      applicable
      disabled={false}
      onApply={apply}
      onDiscard={discard}
    />
  );
  const screen = stack.use(await _fixtureRender(render("first"), { container, router: false }));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Compare").click();
  await screen.rerender(render("second"));
  await expect.element(button("Use recovered")).toBeDisabled();
  // Both the wide and compact actions must reject the stale comparison.
  const discardButtons = [...container.querySelectorAll("button")].filter(
    (control) => control.textContent === "Discard",
  );
  expect(discardButtons).toHaveLength(2);
  for (const control of discardButtons) expect(control.disabled).toBe(true);
  expect(apply).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
  await button("Hide").click();
  await button("Compare").click();
  await button("Use recovered").click();
  expect(apply).toHaveBeenCalledExactlyOnceWith("second");
});
// SCIENT-FORK:END

it("never lets recovered work write over a locked piece or a definition", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(stubLatexReadingFonts());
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

const schema = new Schema({
  nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {} },
  marks: { bold: {}, italic: {} },
});
const RETAINED = schema.node("doc", null, [
  schema.node("paragraph", null, schema.text("Keep me")),
  schema.node("paragraph", null, [
    schema.text("bold", [schema.mark("bold")]),
    schema.text(" and "),
    schema.text("italic", [schema.mark("italic")]),
  ]),
]);
const JOURNAL = `latex-visual:${KEY}`;
const PARKED = `scient:latex-visual-draft:recovered:${KEY}`;
const tiptap = (container: HTMLElement) =>
  container.querySelector(".tiptap")?.getAttribute("contenteditable");
const message = (container: HTMLElement) =>
  container.querySelector(".scient-latex-visual-recovery-message")?.textContent;
const fullStorage = () =>
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });

it.each(["available", "full"])(
  "adopts a peer's accepted checkpoint with %s storage",
  async (storage) => {
    await using stack = new AsyncDisposableStack();
    stack.defer(stubLatexReadingFonts());
    localStorage.clear();
    clearVisualDraft(KEY);
    stack.defer(() => {
      clearVisualDraft(KEY);
      localStorage.clear();
    });
    mocks.readScientSources.mockReset().mockResolvedValue({
      projectState: "initialized",
      issues: [],
      recordDiagnostics: [],
      activeOperation: null,
      records: [],
    });
    const first = document_("First draft.");
    const latest = document_("Latest draft.");
    const open = stack.use(
      await _fixtureRender(<Harness opens={first} twins />, { router: false }),
    );
    const editorText = () =>
      [...open.container.querySelectorAll<HTMLElement>("[data-recovery-pane]")].map(
        (pane) => readMountedLatexVisualTestEditor(pane)?.state.doc.textContent,
      );
    await expect.poll(editorText).toEqual(["First draft.", "First draft."]);
    checkpointVisualDraft(KEY, first, "r1");
    expect(flushVisualDraft(KEY)).toBe(true);
    const unavailable = storage === "full" ? fullStorage() : null;
    try {
      await act(() => {
        checkpointVisualDraft(KEY, latest, "r1", undefined, { source: first });
        changeOutside(latest);
      });
      await expect.poll(editorText).toEqual(["Latest draft.", "Latest draft."]);
      expect(message(open.container)).toBeUndefined();
      expect(readStoredRecovery(KEY)).toBeNull();
      expect(readPersistedVisualDraft(KEY)?.source).toBe(storage === "full" ? first : latest);
    } finally {
      unavailable?.mockRestore();
    }
  },
);

/** Opens the editor over a two-paragraph, formatted journal the full synchronous store cannot take. */
async function openRetained(stack: AsyncDisposableStack, earlierSave = false) {
  stack.defer(stubLatexReadingFonts());
  localStorage.clear();
  clearVisualDraft(KEY);
  stack.defer(async () => {
    const left = await indexedDbDocumentInputs.read(JOURNAL);
    if (left) await indexedDbDocumentInputs.replace(JOURNAL, left.checkpoint.token);
    clearVisualDraft(KEY);
    localStorage.clear();
  });
  expect(await createVisualTypingJournal(KEY).checkpoint("Previous", RETAINED)).toBe(true);
  // An earlier save's live copy, which an outside change turns into recovered work.
  if (earlierSave) {
    checkpointVisualDraft(KEY, SOURCE, "r0");
    expect(flushVisualDraft(KEY)).toBe(true);
  }
  const full = stack.adopt(fullStorage(), (spy) => spy.mockRestore());
  await page.viewport(1200, 900);
  const { container } = stack.use(await _fixtureRender(<Harness />, { router: false }));
  await expectJournalOffered(container);
  return { container, full };
}

async function expectJournalOffered(container: HTMLElement) {
  await expect.poll(() => message(container)).toBe("Unsaved text · editing paused");
  await page.getByRole("button", { name: "View", exact: true }).click();
  const copy = container.querySelector('pre[aria-label="Recovered writing"]')?.textContent;
  expect(copy).toBe("Keep me\n\nbold and italic");
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  expect(tiptap(container)).toBe("false");
  // The notice takes a line of its own; the page, zoom and search controls keep theirs.
  const footer = container.querySelector(".scient-latex-reader-footer")!;
  expect(footer.querySelector(".scient-document-controls")!.clientWidth).toBe(footer.clientWidth);
}

it("keeps a retained journal offered when the file changes while storage stays full", async () => {
  await using stack = new AsyncDisposableStack();
  const { container } = await openRetained(stack, true);
  changeOutside(document_("Changed outside."));
  await expect.element(page.getByText("Changed outside.")).toBeVisible();
  await expectJournalOffered(container);
  expect((await indexedDbDocumentInputs.read(JOURNAL))?.checkpoint.pending).toBe(true);
});

it("keeps a retained journal ahead of other parked work, which is offered after it", async () => {
  await using stack = new AsyncDisposableStack();
  const { container, full } = await openRetained(stack, true);
  // Space returns. The outside change parks the earlier save; the journal waits for Retry.
  full.mockRestore();
  changeOutside(document_("Changed outside."));
  await expect.element(page.getByText("Changed outside.")).toBeVisible();
  expect(localStorage.getItem(PARKED)).toContain("todo");
  await expectJournalOffered(container);
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  // The earlier save is offered next, parked, so editing resumes.
  await expect.poll(() => message(container)).toBe("Unsaved changes");
  await expect.poll(() => tiptap(container)).toBe("true");
  expect(await indexedDbDocumentInputs.read(JOURNAL)).toBeUndefined();
});

it("keeps the paused editor in place through a failed Retry, then imports the exact copy", async () => {
  await using stack = new AsyncDisposableStack();
  const { container, full } = await openRetained(stack);
  // Long enough to scroll, so a remount would lose the reading position.
  changeOutside(document_(Array.from({ length: 80 }, (_, i) => `Line ${i}.`).join("\n\n")));
  await expect.element(page.getByText("Line 79.")).toBeInTheDocument();
  const editor = container.querySelector(".tiptap")!;
  await page.getByRole("button", { name: "View", exact: true }).click();
  const scroller = document.scrollingElement!;
  scroller.scrollTop -= 300;
  const scrolled = scroller.scrollTop;
  expect(scrolled).toBeGreaterThan(0);
  const added: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof Element && node.closest(".scient-latex-document-preparation, .tiptap"))
          added.push(node.className);
  });
  observer.observe(container, { childList: true, subtree: true });
  stack.defer(() => observer.disconnect());
  const typingWrites = (spy: typeof full, from = 0) =>
    spy.mock.calls.slice(from).filter(([key]) => key.endsWith(`typing:${KEY}`));
  const before = full.mock.calls.length;
  const retry = page.getByRole("button", { name: "Retry", exact: true }).element() as HTMLElement;
  retry.focus({ preventScroll: true });
  retry.click();
  // One choice at a time: Discard while Retry runs does nothing.
  (page.getByRole("button", { name: "Discard", exact: true }).element() as HTMLElement).click();
  // The import's refused write settles Retry within the same task.
  await expect.poll(() => typingWrites(full, before).length).toBe(1);
  expect(added).toEqual([]);
  expect(container.querySelector(".tiptap")).toBe(editor);
  expect(scroller.scrollTop).toBe(scrolled);
  expect(document.activeElement).toBe(retry);
  expect(container.querySelector('pre[aria-label="Recovered writing"]')?.textContent).toBe(
    "Keep me\n\nbold and italic",
  );
  expect(tiptap(container)).toBe("false");
  expect((await indexedDbDocumentInputs.read(JOURNAL))?.checkpoint.pending).toBe(true);
  // Retry stays available; once space returns it imports the exact formatted snapshot.
  full.mockRestore();
  using written = vi.spyOn(Storage.prototype, "setItem");
  retry.click();
  await expect.poll(() => message(container)).toBe("Unsaved changes");
  await expect.poll(() => tiptap(container)).toBe("true");
  expect(await indexedDbDocumentInputs.read(JOURNAL)).toBeUndefined();
  expect(parseTypingDraft(typingWrites(written)[0]![1])).toEqual({
    baseSource: "Previous",
    content: RETAINED.toJSON(),
  });
  // Its base is not the file, so it waits as recovered work, formatting intact.
  const converted = "Keep me\n\n\\textbf{bold} and \\emph{italic}";
  expect(JSON.parse(localStorage.getItem(PARKED)!)).toEqual([
    { origin: "typing", source: converted, text: converted, baseRevision: null, snapshot: null },
  ]);
  expect(page.getByRole("button", { name: "Retry", exact: true }).query()).toBeNull();
  expect(latest).toBe(SOURCE);
});

it("acts on a retained journal once, however often its actions are pressed", async () => {
  await using stack = new AsyncDisposableStack();
  const { container } = await openRetained(stack);
  using replace = vi.spyOn(indexedDbDocumentInputs, "replace");
  using read = vi.spyOn(indexedDbDocumentInputs, "read");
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
  expect(latest).toBe(SOURCE);
});

/** Types into a document and closes it once the typing is stored, before its source is published. */
async function closeWhileTyping(stack: AsyncDisposableStack, beforeAccepted: Promise<void>) {
  stack.defer(stubLatexReadingFonts());
  localStorage.clear();
  clearVisualDraft(KEY);
  stack.defer(() => {
    clearVisualDraft(KEY);
    localStorage.clear();
  });
  mocks.readScientSources.mockReset().mockResolvedValue({
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    records: [],
  });
  await page.viewport(1200, 900);
  const { replace } = indexedDbDocumentInputs;
  const stored = Promise.withResolvers<void>();
  stack
    .adopt(vi.spyOn(indexedDbDocumentInputs, "replace"), (spy) => spy.mockRestore())
    .mockImplementation(async (...update) => {
      const typing = update[2]?.checkpoint.pending === true;
      if (!typing) await beforeAccepted;
      const accepted = await replace(...update);
      if (typing) stored.resolve();
      return accepted;
    });
  await using open = await _fixtureRender(<Harness opens={document_("Alpha.")} />, {
    router: false,
  });
  await expect.poll(() => tiptap(open.container)).toBe("true");
  const { view } = readMountedLatexVisualTestEditor(open.container)!;
  view.dispatch(view.state.tr.insertText(" Typed", 1 + "Alpha.".length));
  await stored.promise;
}

it("has no unsaved work when a document closed while typing is reopened at once", async () => {
  await using stack = new AsyncDisposableStack();
  // Storage is slow: closing has published the typing, but its record still says pending.
  const reopened = Promise.withResolvers<void>();
  stack.defer(() => reopened.resolve());
  await closeWhileTyping(stack, reopened.promise);
  expect(latest).toBe(document_("Alpha. Typed"));
  await using again = await _fixtureRender(<Harness opens={latest} />, { router: false });
  reopened.resolve();
  await expect.poll(() => tiptap(again.container)).toBe("true");
  expect(message(again.container)).toBeUndefined();
  expect(typingDraftIdentity(KEY)).toBeNull();
});

it("leaves no record of published typing when a document closes", async () => {
  await using stack = new AsyncDisposableStack();
  await closeWhileTyping(stack, Promise.resolve());
  await expect.poll(() => indexedDbDocumentInputs.read(JOURNAL)).toBeUndefined();
});

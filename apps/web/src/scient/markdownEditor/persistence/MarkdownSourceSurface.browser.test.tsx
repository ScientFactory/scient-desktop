import { createWorkspaceFocusController } from "~/lib/workspaceFocus";
import { render, stubGlobal } from "../../../../test/render";
import "../../../index.css";

import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { MarkdownPairedViews } from "../host/MarkdownPairedViews";
import { ScientMarkdownWorkspaceSurface } from "../ScientMarkdownWorkspaceSurface";
import { ScientMarkdownPersistenceNotice } from "../ui/ScientMarkdownPersistenceNotice";
import {
  focusFileEditorFromPanel,
  focusSourceCaret,
} from "../../fileSurfaces/scientFileEditorBindings";
import { type FileEditor, MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";
import {
  keepBothVersions,
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "./markdownPersistenceRegistry";
import { createTestCheckpointStore } from "./markdownDraftCheckpointTestkit";
import { holdLock } from "../../multiWindow/windowLocks";
import { createBlockedDraft, readBlockedDrafts } from "../../latex/blockedSourceDraft";
import { editorCompositions } from "../../editorFlush/editorComposition";

it("types at the end after replacing a multiline source and acknowledging its save", async () => {
  const target = {
    environmentId: EnvironmentId.make("source-caret-browser"),
    cwd: "/source-caret-browser",
    relativePath: "source.md",
  };
  let disk = { source: "first\nsecond\nthird\nfourth", revision: "initial" };
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    createTransport: () => ({
      write: async (intent) => {
        expect(intent.expectedRevision).toBe(disk.revision);
        disk = { source: intent.source, revision: disk.revision + "!" };
        return { revision: disk.revision };
      },
      read: async () => disk,
      classifyFailure: () => "terminal",
      subscribe: () => () => {},
      project: () => {},
    }),
  });
  const lease = registry.acquire(target, {
    relativePath: target.relativePath,
    contents: disk.source,
    revision: disk.revision,
    byteLength: disk.source.length,
    truncated: false,
  })!;
  const host = document.createElement("div");
  host.style.cssText = "display:flex;width:800px;height:500px";
  try {
    // The lease supplies the document without a route.
    await using _screen = await render(
      <MarkdownSourceSurface
        persistence={lease}
        {...target}
        composerDraftTarget={{
          environmentId: target.environmentId,
          threadId: ThreadId.make("source-caret"),
        }}
        resolvedTheme="light"
        revealRequestId={0}
        wordWrap={false}
        onPostRender={() => {}}
      />,
      { container: host, router: false },
    );
    const source = page.getByRole("textbox");
    await userEvent.click(source);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    await userEvent.keyboard("x{Enter}y{Enter}z{Enter}w");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("x\ny\nz\nw");
    expect(await lease.flushNow()).toBe(true);
    await expect.poll(() => lease.getSnapshot().pending).toBe(false);
    await vi.waitFor(() => {
      const selection = document.getSelection()!;
      expect(selection.isCollapsed).toBe(true);
      expect(selection.anchorNode?.textContent).toBe("w");
      expect(selection.anchorOffset).toBe(1);
    });
    await userEvent.keyboard("!");
    await expect.poll(() => lease.getSnapshot().draftSource).toBe("x\ny\nz\nw!");
    expect(await lease.flushNow()).toBe(true);
    expect(disk.source).toBe("x\ny\nz\nw!");
  } finally {
    lease.release();
  }
});

it("tells a folder flush while an input method composes in the source editor", async () => {
  const target = {
    environmentId: EnvironmentId.make("source-composition-browser"),
    cwd: "/source-composition-browser",
    relativePath: "paper/source.md",
  };
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    createTransport: () => ({
      write: async () => ({ revision: "next" }),
      read: async () => ({ source: "text", revision: "initial" }),
      classifyFailure: () => "terminal",
      subscribe: () => () => {},
      project: () => {},
    }),
  });
  const lease = registry.acquire(target, {
    relativePath: target.relativePath,
    contents: "text",
    revision: "initial",
    byteLength: 4,
    truncated: false,
  })!;
  const host = document.createElement("div");
  host.style.cssText = "display:flex;width:800px;height:500px";
  const composing = () =>
    editorCompositions.composingWhere((file) => file.environmentId === target.environmentId);
  try {
    // The lease supplies the document without a route.
    await using _screen = await render(
      <MarkdownSourceSurface
        persistence={lease}
        {...target}
        composerDraftTarget={{
          environmentId: target.environmentId,
          threadId: ThreadId.make("source-composition"),
        }}
        resolvedTheme="light"
        revealRequestId={0}
        wordWrap={false}
        onPostRender={() => {}}
      />,
      { container: host, router: false },
    );
    const source = page.getByRole("textbox");
    await userEvent.click(source);
    expect(composing()).toEqual([]);
    source.element().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await expect.poll(composing).toEqual([target]);
    source.element().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await expect.poll(composing).toEqual([]);
  } finally {
    lease.release();
  }
  expect(editorCompositions.targets()).not.toContainEqual(target);
});

function reviewPanel(lease: MarkdownPersistenceLease, rendered = false) {
  const reviewCaret = { current: null as (() => boolean) | null };
  const target = lease.target;
  let editor: FileEditor | null = null;
  return {
    editor: () => editor,
    panel: (
      <div
        data-workspace-area="panel"
        tabIndex={-1}
        style={{ display: "flex", flexDirection: "column", width: 800, height: 500 }}
      >
        <div contentEditable suppressContentEditableWarning>
          Title
        </div>
        <ScientMarkdownPersistenceNotice
          persistence={lease}
          returnToSource={() =>
            rendered ? (reviewCaret.current?.() ?? false) : focusSourceCaret(editor)
          }
        />
        {rendered ? (
          <MarkdownPairedViews
            persistence={lease}
            requested="rendered"
            revealRequestId={0}
            revealLine={null}
            onActivated={() => {}}
            onSwitch={() => {}}
            focusReviewCaret={reviewCaret}
            rendered={(binding) => (
              <ScientMarkdownWorkspaceSurface
                persistence={lease}
                viewBinding={binding}
                ariaLabel="Rendered notes"
              />
            )}
            source={() => null}
          />
        ) : (
          <MarkdownSourceSurface
            persistence={lease}
            {...target}
            composerDraftTarget={{
              environmentId: target.environmentId,
              threadId: ThreadId.make("source-review"),
            }}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onEditorChange={(current) => {
              editor = current;
            }}
            onPostRender={() => {}}
          />
        )}
      </div>
    ),
  };
}

it.each(
  ["Source", "Rendered"].flatMap((view) => [
    { view, caret: "automatic", choice: "Keep my draft" },
    { view, caret: "placed", choice: "Keep my draft" },
    // Even a deliberately placed caret must not reclaim focus while reading the file.
    { view, caret: "placed", choice: "Use the file" },
  ]),
)("restored Markdown $view with $caret caret after $choice", async ({ view, caret, choice }) => {
  const target = {
    environmentId: EnvironmentId.make("restored-md"),
    cwd: "/synthetic",
    relativePath: "notes.md",
  };
  const draftSource = "First paragraph";
  let reading: Promise<void> | undefined;
  let disk = { source: "Outside edit", revision: "outside" };
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore([
      [
        projectFileOperationKey(target),
        {
          token: "saved",
          baselineSource: "Original",
          baselineRevision: "initial",
          draftSource,
          conflict: true,
        },
      ],
    ]),
    createTransport: () => ({
      read: async () => {
        await reading;
        return disk;
      },
      write: async ({ source }) => {
        disk = { source, revision: disk.revision + "!" };
        return { revision: disk.revision };
      },
      classifyFailure: () => "terminal",
      subscribe: () => () => {},
      project: () => {},
    }),
  });
  const lease = await registry.open(target);
  using _lease = { [Symbol.dispose]: () => lease.release() };
  const controller = createWorkspaceFocusController(document);
  using _focus = { [Symbol.dispose]: () => controller.dispose() };
  const { panel, editor } = reviewPanel(lease, view === "Rendered");
  await using _screen = await render(panel, { router: false });
  const input = page.getByRole("textbox");
  if (view === "Rendered") {
    await expect.element(input).toHaveTextContent(draftSource);
    (input.element() as HTMLElement).focus();
    expect(document.activeElement).toBe(input.element());
  } else {
    await expect.poll(() => editor()?.getFile()?.contents).toBe(draftSource);
    focusFileEditorFromPanel(editor()!, null);
    await expect
      .poll(() => document.activeElement?.shadowRoot?.activeElement)
      .toBe(input.element());
  }
  if (caret === "placed") {
    await userEvent.click(input);
    await userEvent.keyboard("{End}{ArrowLeft}");
  }
  await userEvent.click(page.getByRole("button", { name: "Review changes" }));
  const gate = Promise.withResolvers<void>();
  if (choice === "Use the file") reading = gate.promise;
  try {
    await userEvent.click(page.getByRole("button", { name: choice }));
    await userEvent.keyboard("NEWEST");
  } finally {
    gate.resolve();
  }
  await expect.poll(() => lease.getSnapshot().restoredDraft).toBe(false);
  expect(await lease.flushNow()).toBe(true);
  if (choice === "Keep my draft" && caret === "placed") {
    expect(disk.source).toBe("First paragrapNEWESTh");
  } else {
    expect(disk.source).toBe(choice === "Keep my draft" ? draftSource : "Outside edit");
    expect(document.activeElement?.getAttribute("data-workspace-area")).toBe("panel");
  }
});

it("returns to the bibliography caret through the review popover", async () => {
  const target = {
    environmentId: EnvironmentId.make("bib-caret"),
    cwd: "/bib-caret",
    relativePath: "refs.bib",
  };
  const original = "@article{one,\r\n title={Paper},\r\n}";
  let disk = { source: original, revision: "initial" };
  let reading: Promise<void> | undefined;
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    reconcile: () => keepBothVersions,
    debounceMs: 5000,
    createTransport: () => ({
      write: async (intent) => {
        expect(intent.expectedRevision).toBe(disk.revision);
        disk = { source: intent.source, revision: disk.revision + "!" };
        return { revision: disk.revision };
      },
      read: async () => {
        await reading;
        return disk;
      },
      classifyFailure: () => "conflict",
      subscribe: () => () => {},
      project: () => {},
    }),
  });
  const lease = registry.acquire(target, {
    relativePath: target.relativePath,
    contents: original,
    revision: disk.revision,
    byteLength: original.length,
    truncated: false,
  })!;
  using _lease = { [Symbol.dispose]: () => lease.release() };
  const controller = createWorkspaceFocusController(document);
  using _focus = { [Symbol.dispose]: () => controller.dispose() };
  let hasCaret = true;
  const { panel, editor } = reviewPanel({
    ...lease,
    getRecoveryCopyStatus: () => (hasCaret ? null : "owned"),
  });
  await using _screen = await render(panel, { router: false });
  const source = page.getByRole("textbox");
  await expect.element(source).toHaveAttribute("contenteditable", "true");
  // Pierre handles paste directly, without emitting beforeinput or input.
  await expect.poll(editor).not.toBeNull();
  editor()!.focus({ lineNumber: 1, character: original.indexOf("\r"), preventScroll: true });
  await expect.poll(() => document.activeElement?.shadowRoot?.activeElement).toBe(source.element());
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", " mine");
  source.element().dispatchEvent(
    new ClipboardEvent("paste", {
      clipboardData,
      bubbles: true,
      composed: true,
      cancelable: true,
    }),
  );
  disk = { source: original.replace("Paper", "Other"), revision: "outside" };
  await lease.refresh();
  const choose = async (name: string) => {
    await userEvent.click(page.getByRole("button", { name: "Review changes" }));
    // Hold the disk read past the workspace's next-frame focus recovery.
    const gate = Promise.withResolvers<void>();
    reading = gate.promise;
    try {
      await userEvent.click(page.getByRole("button", { name }));
      // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- the workspace can steal focus on the next frame without emitting a completion event.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (hasCaret) expect(document.activeElement?.tagName).toBe("DIFFS-CONTAINER");
    } finally {
      gate.resolve();
    }
    await expect.poll(() => lease.getSnapshot().conflict).toBeNull();
  };
  await choose("Keep my draft");
  await userEvent.keyboard(" next");
  expect(await lease.flushNow()).toBe(true);
  expect(disk.source).toBe(original.replace("one,", "one, mine next"));
  await userEvent.keyboard(" discard");
  const theirs = disk.source.replace("Paper", "Other");
  disk = { source: theirs, revision: "next" };
  await lease.refresh();
  await choose("Use the file");
  await userEvent.keyboard(" kept");
  expect(await lease.flushNow()).toBe(true);
  expect(disk.source).toBe(theirs.replace("next", "next kept"));

  // A linked bibliography can be reviewed before the user puts a caret in it.
  hasCaret = false;
  const draft = disk.source + "% draft";
  lease.change(draft, lease.getSnapshot().editVersion);
  disk = { source: original, revision: "outside-again" };
  await lease.refresh();
  await expect.element(page.getByText(/Changes aren’t backed up/)).toBeVisible();
  await expect.poll(editor).not.toBeNull();
  editor()!.setSelections([]);
  focusFileEditorFromPanel(editor()!, null);
  await expect.poll(() => document.activeElement?.shadowRoot?.activeElement).toBe(source.element());
  await choose("Keep my draft");
  // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- a completed disk read removes the trigger, then the workspace recovers focus.
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await userEvent.keyboard("ZZ");
  expect(document.querySelector("[contenteditable=true]")?.textContent).toBe("Title");
  expect(document.activeElement?.getAttribute("data-workspace-area")).toBe("panel");
  expect(await lease.flushNow()).toBe(true);
  expect(disk.source).toBe(draft);

  lease.change(draft + " more", lease.getSnapshot().editVersion);
  disk = { source: original, revision: "outside-final" };
  await lease.refresh();
  await expect.poll(editor).not.toBeNull();
  focusFileEditorFromPanel(editor()!, null);
  await choose("Use the file");
  await userEvent.keyboard("XX");
  expect(lease.getSnapshot().draftSource).toBe(original);
  expect(document.activeElement?.getAttribute("data-workspace-area")).toBe("panel");
});

it.each([
  { relativePath: "paper.tex", caret: "none" },
  { relativePath: "refs.bib", caret: "automatic" },
  { relativePath: "refs.bib", caret: "deliberate" },
])(
  "keeps the blocked window's latest $relativePath apart from the contested journal (caret: $caret)",
  async ({ relativePath, caret }) => {
    const target = {
      environmentId: EnvironmentId.make("contested-journal"),
      cwd: "/synthetic",
      relativePath,
    };
    const store = createTestCheckpointStore();
    let taken = true;
    let disk = { source: "Original", revision: "initial" };
    const write = vi.fn(async ({ source }: { source: string }) => {
      disk = { source, revision: disk.revision + "!" };
      return { revision: disk.revision };
    });
    const registry = new MarkdownPersistenceRegistry({
      keepsCheckpoint: () => false,
      checkpointStore: {
        read: store.read,
        replace: (...args) => (taken ? Promise.resolve(false) : store.replace(...args)),
      },
      createTransport: () => ({
        write,
        read: async () => disk,
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(target, {
      relativePath,
      contents: "Original",
      revision: "initial",
      byteLength: 8,
      truncated: false,
    })!;
    using _lease = { [Symbol.dispose]: () => lease.release() };
    const keys = () =>
      Object.keys(localStorage).filter(
        (k) =>
          k.startsWith("scient:latex-blocked:") &&
          k.includes("contested-journal") &&
          k.includes(relativePath),
      );
    try {
      lease.change("First draft", lease.getSnapshot().editVersion);
      expect(await lease.flushNow()).toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(lease.hasBlockedDraft?.()).toBe(true);
      lease.change("Latest unsaved text", lease.getSnapshot().editVersion);
      expect(keys()).toHaveLength(1);
      const key = keys()[0]!;
      const saved = localStorage.getItem(key);
      expect(saved).toBe("Latest unsaved text");
      expect(await readBlockedDrafts(target)).toEqual([]);
      {
        const setItem = Storage.prototype.setItem;
        using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
          this: Storage,
          name,
          value,
        ) {
          if (name === key) throw new DOMException("Full", "QuotaExceededError");
          setItem.call(this, name, value);
        });
        lease.change("More typing", lease.getSnapshot().editVersion);
        expect(lease.hasBlockedDraft?.()).toBe(false);
        expect(localStorage.getItem(key)).toBe(saved);
        // A restored draft can hit a second conflict. The old copy no longer
        // covers what is on screen, even though the restore flag is still set.
        const restored = {
          ...lease.getSnapshot(),
          restoredDraft: true,
          error: null,
          conflict: { externalSource: "Other changes", externalRevision: "outside" },
        };
        await using _warning = await render(
          <ScientMarkdownPersistenceNotice
            persistence={{ ...lease, getSnapshot: () => restored }}
          />,
          { router: false },
        );
        expect(_warning.container.textContent).toContain("Changes aren’t backed up");
      }
      taken = false;
      expect(await lease.flushNow()).toBe(true);
      expect(keys()).toEqual([]);
      // Replay the stored bytes after this writer has gone, as on a crash.
      const writer = holdLock(navigator.locks, key, "exclusive");
      await writer.granted;
      try {
        localStorage.setItem(key, saved!);
        expect(await readBlockedDrafts(target)).toEqual([]);
      } finally {
        await writer.release();
      }
      // A remount can drop the first lookup while the second is already in flight.
      const recovered = [{ key, source: saved }];
      expect(await Promise.all([readBlockedDrafts(target), readBlockedDrafts(target)])).toEqual([
        recovered,
        recovered,
      ]);
      lease.change("Current text", lease.getSnapshot().editVersion);
      expect(await lease.flushNow()).toBe(true);
      const controller = createWorkspaceFocusController(document);
      using _focus = { [Symbol.dispose]: () => controller.dispose() };
      const hasCaret = caret === "deliberate";
      const { panel, editor } = reviewPanel(lease);
      await using _screen = await render(panel, { router: false });
      await expect.element(page.getByText("Earlier edits available")).toBeVisible();
      const source = page.getByRole("textbox");
      await expect.element(source).toHaveAttribute("contenteditable", "true");
      if (caret === "automatic") {
        // The panel focuses the first visible line when the file opens.
        await expect.poll(editor).not.toBeNull();
        focusFileEditorFromPanel(editor()!, null);
        await expect
          .poll(() => document.activeElement?.shadowRoot?.activeElement)
          .toBe(source.element());
      }
      if (hasCaret) {
        await userEvent.click(source, { position: { x: 300, y: 5 } });
        await userEvent.keyboard("{End}{ArrowLeft}");
      }
      await userEvent.click(page.getByRole("button", { name: "Review changes" }));
      await expect.element(page.getByText("Latest unsaved text")).toBeVisible();
      await expect
        .element(page.getByLabelText("Review changes").getByText("Current text"))
        .toBeVisible();
      using click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      using copied = vi.spyOn(URL, "createObjectURL");
      await userEvent.click(page.getByRole("button", { name: "Save a copy" }));
      expect(click).toHaveBeenCalledOnce();
      expect(await (copied.mock.calls[0]![0] as Blob).text()).toBe(saved);
      expect(localStorage.getItem(key)).toBe(saved);
      expect(write).toHaveBeenCalledTimes(2);
      await userEvent.click(page.getByRole("button", { name: "Discard" }));
      await userEvent.keyboard("XY");
      expect(keys()).toEqual([]);
      // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- workspace focus recovery runs on removal in the next frame.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(document.querySelector("[contenteditable=true]")?.textContent).toBe("Title");
      if (!hasCaret)
        expect(document.activeElement?.getAttribute("data-workspace-area")).toBe("panel");
      expect(lease.getSnapshot().draftSource).toBe(hasCaret ? "Current texXYt" : "Current text");
      expect(await lease.flushNow()).toBe(true);
      expect(disk.source).toBe(hasCaret ? "Current texXYt" : "Current text");
      // Without Web Locks another tab could discard even a live copy.
      if (hasCaret) {
        using _navigator = stubGlobal("navigator", {});
        const unguarded = createBlockedDraft(target);
        try {
          unguarded.update("Local only");
          expect(localStorage.getItem(keys()[0]!)).toBe("Local only");
          expect(unguarded.protects("Local only")).toBe(false);
        } finally {
          unguarded.retire();
        }
      }
    } finally {
      for (const key of keys()) localStorage.removeItem(key);
    }
  },
);

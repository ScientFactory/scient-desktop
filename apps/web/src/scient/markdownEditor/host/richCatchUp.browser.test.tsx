import { render } from "../../../../test/render";
import "../../../index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";

import { ScientMarkdownWorkspaceSurface } from "../ScientMarkdownWorkspaceSurface";
import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import { MarkdownPersistenceRegistry } from "../persistence/markdownPersistenceRegistry";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import {
  followPreparedUpdates,
  heldParses,
  longDocument,
  type HeldParses,
} from "./heldParses.testkit";
import { MarkdownPairedViews } from "./MarkdownPairedViews";
import type { MarkdownViewSwitch } from "./markdownViewSwitch";

async function renderRendered(
  name: string,
  source: string,
  parses: HeldParses,
  options: { readonly keepLocalOverConflicts?: boolean } = {},
) {
  const target = {
    environmentId: EnvironmentId.make(`rich-catch-up-${name}`),
    cwd: `/rich-catch-up-${name}`,
    relativePath: "notes.md",
  };
  let disk = { source, revision: "initial" };
  const hints: Array<(reason: string) => void> = [];
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    // The writer's text stays unsaved, so the file changing on disk meets it.
    debounceMs: 60_000,
    ...options,
    createTransport: () => ({
      write: async (intent) => {
        // Compare and swap, as the file system does: a save never replaces a file it has not seen.
        if (intent.expectedRevision !== disk.revision) throw "conflict";
        disk = { source: intent.source, revision: disk.revision + "!" };
        return { revision: disk.revision };
      },
      read: async () => disk,
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
      subscribe: ({ hint }) => {
        hints.push(hint);
        return () => hints.splice(hints.indexOf(hint), 1);
      },
      project: () => {},
    }),
  });
  const lease = registry.acquire(target, {
    relativePath: target.relativePath,
    contents: source,
    revision: disk.revision,
    byteLength: source.length,
    truncated: false,
  })!;
  // What Rendered's outside-change projection answers, each time the document asks it.
  const projected: unknown[] = [];
  const register = lease.registerExternalProjection;
  vi.spyOn(lease, "registerExternalProjection").mockImplementation((prepare, waits) =>
    register((update) => {
      const result = prepare(update);
      projected.push(result);
      return result;
    }, waits),
  );
  const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
  let handle: MarkdownViewSwitch | null = null;
  const host = document.createElement("div");
  host.style.cssText = "display:flex;width:800px;height:500px";
  const screen = await render(
    <MarkdownPairedViews
      persistence={lease}
      requested="rendered"
      revealRequestId={0}
      revealLine={null}
      onActivated={() => {}}
      onSwitch={(next) => {
        handle = next;
      }}
      rendered={(binding) => (
        <ScientMarkdownWorkspaceSurface
          persistence={lease}
          viewBinding={binding}
          ariaLabel="Rendered notes"
          ledgerParser={parses.parser}
        />
      )}
      source={(binding) => (
        <MarkdownSourceSurface
          persistence={lease}
          viewBinding={binding}
          {...target}
          composerDraftTarget={{
            environmentId: target.environmentId,
            threadId: ThreadId.make(`rich-catch-up-${name}`),
          }}
          resolvedTheme="light"
          revealRequestId={0}
          wordWrap={false}
          onPostRender={() => {}}
        />
      )}
    />,
    { container: host, router: false },
  );
  const viewSwitch = () => {
    if (handle === null) throw new Error("The paired views gave no switch.");
    return handle;
  };
  await expect
    .poll(() =>
      (mount.mock.instances as unknown as ScientMarkdownEditorView[]).some(
        (controller) => controller.view?.dom.isConnected,
      ),
    )
    .toBe(true);
  const controller = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
    (instance) => instance.view?.dom.isConnected,
  )!;
  // Every whole parse that would run on the main thread: the host taking a text the view does
  // not show through `synchronizePersistence` reparses it there.
  const mainThreadParses: string[] = [];
  const session = controller.session;
  const synchronize = session.synchronizePersistence.bind(session);
  vi.spyOn(session, "synchronizePersistence").mockImplementation((snapshot) => {
    if (snapshot.draftSource !== session.session.draftSource && session.pendingWriteback === null)
      mainThreadParses.push(snapshot.draftSource.slice(0, 20));
    return synchronize(snapshot);
  });
  return {
    lease,
    controller,
    viewSwitch,
    mainThreadParses,
    projected,
    /** The file on disk changes, as another program would change it. */
    changeOnDisk: (next: string) => {
      disk = { source: next, revision: `${disk.revision}*` };
      for (const hint of hints) hint("changed");
    },
    [Symbol.asyncDispose]: async () => {
      parses.release();
      await screen[Symbol.asyncDispose]();
      lease.release();
      mount.mockRestore();
    },
  };
}

/** Types at the end of the rich view's first line, as the writer would. */
async function typeAtFirstLineEnd(controller: ScientMarkdownEditorView, text: string) {
  const view = controller.view!;
  const end = view.state.doc.child(0).nodeSize - 1;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
  view.focus();
  await userEvent.keyboard(text);
}

const heading = (controller: ScientMarkdownEditorView) =>
  controller.view!.dom.querySelector("h1")?.textContent;

describe("a shown paired Rendered view the document changes under", () => {
  it("restores a recovery copy with the parse in the worker, read-only until it shows it", async () => {
    const parses = heldParses();
    const source = longDocument("Kept");
    await using screen = await renderRendered("restore", source, parses);
    const { lease, controller } = screen;
    await typeAtFirstLineEnd(controller, "Y");
    const typed = `# KeptY${source.slice("# Kept".length)}`;
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(typed);
    // A document-wide change on disk cannot merge with the writer's: the writer's text stays,
    // and the file's is kept to restore.
    const replaced = longDocument("Replaced", "Section");
    screen.changeOnDisk(replaced);
    screen.changeOnDisk(replaced);
    await expect.poll(() => lease.getSnapshot().recoverySource).toBe(replaced);
    expect(controller.session.session.draftSource).toBe(typed);

    parses.hold();
    expect(lease.restoreRecovery()).toBe(true);
    expect(lease.getSnapshot().draftSource).toBe(replaced);
    await expect.poll(() => parses.state.waiting.length).toBeGreaterThan(0);
    // The view still shows the writer's text, and takes no input while it waits.
    expect(controller.session.session.draftSource).toBe(typed);
    expect(controller.view!.editable).toBe(false);
    const notice = page.getByText("Editing paused while the document updates…");
    await expect.element(notice).toBeVisible();
    const version = lease.getSnapshot().editVersion;
    await userEvent.keyboard("Z");
    expect(lease.getSnapshot()).toMatchObject({ draftSource: replaced, editVersion: version });

    parses.release();
    await expect.poll(() => controller.session.session.draftSource).toBe(replaced);
    expect(heading(controller)).toBe("Replaced");
    expect(controller.view!.editable).toBe(true);
    await expect.element(notice).not.toBeInTheDocument();
    // The writer was in the view: it has the keyboard again, and its edits go in.
    expect(controller.view!.hasFocus()).toBe(true);
    const end = controller.view!.state.doc.child(0).nodeSize - 1;
    controller.view!.dispatch(
      controller.view!.state.tr.setSelection(TextSelection.create(controller.view!.state.doc, end)),
    );
    await userEvent.keyboard("Q");
    await expect
      .poll(() => lease.getSnapshot().draftSource)
      .toBe(`# ReplacedQ${replaced.slice("# Replaced".length)}`);
    expect(screen.viewSwitch().getState()).toMatchObject({
      active: "rendered",
      status: { kind: "idle" },
    });
    expect(screen.mainThreadParses).toEqual([]);
  });

  it("takes the file's text as a conflict choice, without parsing on the main thread", async () => {
    const parses = heldParses();
    const source = longDocument("Kept");
    await using screen = await renderRendered("disk-choice", source, parses, {
      keepLocalOverConflicts: false,
    });
    const { lease, controller } = screen;
    await typeAtFirstLineEnd(controller, "Y");
    await expect.poll(() => lease.getSnapshot().draftSource).not.toBe(source);
    const replaced = longDocument("Replaced", "Section");
    screen.changeOnDisk(replaced);
    await expect.poll(() => lease.getSnapshot().conflict?.externalSource).toBe(replaced);

    parses.hold();
    // The choice is made from the notice: the writer is not in the view.
    controller.view!.dom.blur();
    await lease.resolveWithDisk();
    expect(lease.getSnapshot()).toMatchObject({ draftSource: replaced, conflict: null });
    await expect.poll(() => parses.state.waiting.length).toBeGreaterThan(0);
    expect(controller.view!.editable).toBe(false);

    parses.release();
    await expect.poll(() => heading(controller)).toBe("Replaced");
    expect(controller.session.session.draftSource).toBe(replaced);
    expect(controller.view!.editable).toBe(true);
    // Focus stays where the writer left it.
    expect(controller.view!.hasFocus()).toBe(false);
    expect(screen.mainThreadParses).toEqual([]);
  });

  it("hands a text it cannot show to Source, which keeps it editable", async () => {
    const parses = heldParses();
    const source = longDocument("Kept");
    await using screen = await renderRendered("refused", source, parses);
    const { lease, controller } = screen;
    await typeAtFirstLineEnd(controller, "Y");
    const replaced = longDocument("Replaced", "Section");
    screen.changeOnDisk(replaced);
    await expect.poll(() => lease.getSnapshot().recoverySource).toBe(replaced);

    parses.state.refuse = true;
    expect(lease.restoreRecovery()).toBe(true);
    await expect
      .poll(() => screen.viewSwitch().getState())
      .toMatchObject({ active: "source", status: { kind: "failed", target: "rendered" } });
    // Nothing was taken or lost: the document has the restored text, shown as source.
    expect(lease.getSnapshot()).toMatchObject({ draftSource: replaced, conflict: null });
    await userEvent.click(page.getByRole("textbox"));
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}W");
    await expect
      .poll(() => lease.getSnapshot().draftSource)
      .toBe(`# ReplacedW${replaced.slice("# Replaced".length)}`);
    expect(screen.mainThreadParses).toEqual([]);
  });

  it("goes back to the document after its own edit was refused, parsing in the worker", async () => {
    const parses = heldParses();
    const source = longDocument("Kept");
    await using screen = await renderRendered("stale-edit", source, parses);
    const { lease, controller } = screen;
    const replaced = longDocument("Replaced", "Section");
    parses.hold();
    // The document moves on (another writer of the same document), and the writer types before
    // the view has heard of it: the edit is based on text the document no longer has.
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: 0, end: source.length, replacement: replaced }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    const view = controller.view!;
    const end = view.state.doc.child(0).nodeSize - 1;
    view.dispatch(view.state.tr.insertText("Y", end));
    expect(lease.getSnapshot().draftSource).toBe(replaced);
    await expect.poll(() => parses.state.waiting.length).toBeGreaterThan(0);
    expect(controller.view!.editable).toBe(false);

    parses.release();
    await expect.poll(() => heading(controller)).toBe("Replaced");
    expect(controller.session.session.draftSource).toBe(replaced);
    expect(lease.getSnapshot().draftSource).toBe(replaced);
    expect(controller.view!.editable).toBe(true);
    expect(screen.mainThreadParses).toEqual([]);
  });
});

describe("an outside change a shown paired Rendered view prepares in the worker", () => {
  it("tries again when other work cancels its parse, and shows the file without a conflict", async () => {
    const parses = heldParses();
    const source = longDocument("Kept");
    await using screen = await renderRendered("cancelled", source, parses);
    const { lease, controller } = screen;
    await typeAtFirstLineEnd(controller, "Y");
    const typed = `# KeptY${source.slice("# Kept".length)}`;
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(typed);
    // Changes at both ends of the file merge with the writer's text, and need a whole parse.
    const bothEnds = (text: string) =>
      `Intro.\n\n${text.replace("Paragraph 299 ", "Paragraph last ")}`;
    const onDisk = bothEnds(source);
    parses.hold();
    screen.changeOnDisk(onDisk);
    // Other work on the rich editor keeps starting whole parses of its own, each cancelling this
    // view's: it is asked again each time, never taken as a refusal.
    let parsesSoFar = 0;
    for (let round = 0; round < 4; round += 1) {
      await expect.poll(() => parses.state.waiting.length).toBeGreaterThan(parsesSoFar);
      const other = controller.session.prepareSourceUpdate({
        previousSource: typed,
        source: longDocument("Other", "Item"),
        patches: [{ start: 0, end: typed.length, replacement: longDocument("Other", "Item") }],
        editVersion: lease.getSnapshot().editVersion,
      });
      expect(other.kind).toBe("pending");
      parsesSoFar = parses.state.waiting.length;
    }
    await expect.poll(() => parses.state.waiting.length).toBeGreaterThan(parsesSoFar);
    expect(lease.getSnapshot()).toMatchObject({ draftSource: typed, conflict: null });

    parses.release();
    const merged = bothEnds(typed);
    await expect.poll(() => controller.session.session.draftSource).toBe(merged);
    expect(lease.getSnapshot()).toMatchObject({ draftSource: merged, conflict: null });
    expect(lease.getSnapshot().recoverySource ?? null).toBeNull();
    expect(screen.mainThreadParses).toEqual([]);
  });

  it("waits for a composition begun in an equation during its parse, losing none of it", async () => {
    const parses = heldParses();
    const source = `Line with $x^2$ math.\n\n${longDocument("Kept")}`;
    await using screen = await renderRendered("composing", source, parses);
    const { lease, controller } = screen;
    const view = controller.view!;
    let math = -1;
    view.state.doc.descendants((node, position) => {
      if (node.type.name === "inline_math") math = position;
    });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, math)));
    const field = await vi.waitFor(() => {
      const found = view.dom.querySelector<HTMLTextAreaElement>(".scient-markdown-math-source");
      if (found === null || found.hidden) throw new Error("The equation field is not open yet.");
      return found;
    });
    field.focus();
    const prepared = followPreparedUpdates(controller.session);
    parses.hold();
    // The equation's own paragraph changes too, so showing the change rebuilds its field.
    const outside = source
      .replace("Line with", "A line with")
      .replace("Paragraph 299 ", "Paragraph last ");
    screen.changeOnDisk(outside);
    await expect.poll(() => parses.state.waiting.length).toBe(1);

    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    field.setRangeText("y", field.value.length, field.value.length, "end");
    parses.release();
    await prepared();
    // The change is ready, but the field and its text stay.
    expect(field.isConnected && document.activeElement === field).toBe(true);
    expect(field.value).toBe("x^2y");
    expect(lease.getSnapshot().draftSource).toBe(source);

    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "y" }));
    // Both changed the paragraph: the writer's text stays, and the file's is kept to restore.
    await expect.poll(() => lease.getSnapshot().recoverySource).toBe(outside);
    const composed = source.replace("x^2", "x^2y");
    expect(lease.getSnapshot()).toMatchObject({ draftSource: composed, conflict: null });
    expect(controller.session.session.draftSource).toBe(composed);
    expect(screen.mainThreadParses).toEqual([]);
  });
});

describe("a shown paired Rendered view the writer undoes in", () => {
  it("goes on with an outside change's parse when an undo finds nothing to take", async () => {
    const parses = heldParses();
    const source = longDocument("Kept");
    await using screen = await renderRendered("empty-undo", source, parses);
    const { controller } = screen;
    const outside = `Intro.\n\n${source.replace("Paragraph 299 ", "Paragraph last ")}`;
    parses.hold();
    const opening = parses.started();
    screen.changeOnDisk(outside);
    await expect.poll(() => parses.state.waiting.length).toBe(1);
    controller.view!.focus();
    for (let press = 0; press < 3; press += 1)
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    parses.release();
    await expect.poll(() => controller.session.session.draftSource).toBe(outside);
    expect(parses.started()).toBe(opening + 1);
  });
  it("lets an undo waiting for its parse, and a redo queued behind it, go before an outside change", async () => {
    const parses = heldParses();
    const before = longDocument("Before");
    await using screen = await renderRendered("history-first", before, parses);
    const { lease, controller } = screen;
    const after = longDocument("After", "Section");
    // A document-wide step, saved: the file and the document agree on it.
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: 0, end: before.length, replacement: after }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    await expect.poll(() => heading(controller)).toBe("After");
    await expect(lease.flushNow()).resolves.toBe(true);

    const drafts = [lease.getSnapshot().draftSource];
    const stopRecording = lease.subscribe(() => {
      const draft = lease.getSnapshot().draftSource;
      if (drafts.at(-1) !== draft) drafts.push(draft);
    });
    parses.hold();
    controller.view!.focus();
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => parses.state.waiting.length).toBe(1);
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    const outside = longDocument("After", "Part");
    const asked = screen.projected.length;
    screen.changeOnDisk(outside);
    await expect.poll(() => screen.projected.length).toBeGreaterThan(asked);
    // The view waits for the writer's steps: no parse of its own, which would cancel theirs.
    expect(screen.projected.slice(asked)).toContain("defer");
    expect(parses.state.waiting).toHaveLength(1);
    expect(lease.getSnapshot().draftSource).toBe(after);

    parses.release();
    // The undo, the queued redo, then the outside change on the text they left.
    await expect.poll(() => lease.getSnapshot().draftSource).toBe(outside);
    await expect.poll(() => controller.session.session.draftSource).toBe(outside);
    stopRecording();
    // Nothing dropped: the undo and the redo were each taken before the outside change.
    expect(drafts).toEqual([after, before, after, outside]);
    expect(lease.getSnapshot().canRedo).toBe(false);
    expect(screen.mainThreadParses).toEqual([]);
  });

  it.each([
    { read: "", readsBetween: false },
    // Source opening beside Rendered has the document read the file again, whenever it is ready.
    // The change cannot be merged with the undone text, only with what the redo leaves.
    { read: ", also when the file is read between them", readsBetween: true },
  ])(
    "takes an undo and a redo pressed during an outside change's parse first$read",
    async ({ readsBetween }) => {
      const parses = heldParses();
      const before = longDocument("Before");
      await using screen = await renderRendered("undo-during-outside", before, parses);
      const { lease, controller } = screen;
      const after = longDocument("After", "Section");
      expect(
        lease.applyEdit({
          basedOnVersion: lease.getSnapshot().editVersion,
          patches: [{ start: 0, end: before.length, replacement: after }],
          origin: "source",
          history: "new",
        }).accepted,
      ).toBe(true);
      await expect.poll(() => heading(controller)).toBe("After");
      await expect(lease.flushNow()).resolves.toBe(true);
      parses.hold();
      const outside = `Intro.\n\n${after}\nOutro.\n`;
      screen.changeOnDisk(outside);
      await expect.poll(() => parses.state.waiting.length).toBe(1);
      const drafts = [lease.getSnapshot().draftSource];
      const stopRecording = lease.subscribe(() => {
        const draft = lease.getSnapshot().draftSource;
        if (drafts.at(-1) === draft) return;
        drafts.push(draft);
        if (readsBetween && draft === before) queueMicrotask(() => lease.resumeExternalUpdates());
      });
      controller.view!.focus();
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
      // Its own parse starts at once, not after the one for the outside change.
      expect(parses.state.waiting).toHaveLength(2);
      await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
      parses.release();
      // The undo and the redo behind it, then the outside change: none lost, none out of order.
      await expect.poll(() => controller.session.session.draftSource).toBe(outside);
      stopRecording();
      expect(drafts).toEqual([after, before, after, outside]);
      expect(lease.getSnapshot()).toMatchObject({ draftSource: outside, conflict: null });
      expect(screen.mainThreadParses).toEqual([]);
    },
  );

  it("refuses an edit made on older text, never replacing the document with the view's", async () => {
    const parses = heldParses();
    const source = "# Title\n\nalpha\n";
    await using screen = await renderRendered("stale-edit", source, parses);
    const { lease, controller } = screen;
    const change = vi.spyOn(lease, "change");
    const view = controller.view!;
    // The document takes a Source edit; before Rendered is brought to it, a key lands there.
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: source.length - 1, end: source.length - 1, replacement: " beta" }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    const end = view.state.doc.child(0).nodeSize - 1;
    view.dispatch(view.state.tr.insertText("Q", end));
    expect(change).not.toHaveBeenCalled();
    const expected = "# Title\n\nalpha beta\n";
    expect(lease.getSnapshot().draftSource).toBe(expected);
    // Rendered is brought back to the document.
    await expect.poll(() => controller.session.session.draftSource).toBe(expected);
    expect(lease.getSnapshot().draftSource).toBe(expected);
    expect(screen.mainThreadParses).toEqual([]);
  });
});

describe("a Rendered view the document switches to", () => {
  it("fails the switch when showing its update throws, and a retry shows the document", async () => {
    const parses = heldParses();
    const source = longDocument("Kept");
    await using screen = await renderRendered("throwing", source, parses);
    const { lease, controller, viewSwitch } = screen;
    viewSwitch().request("source");
    await expect
      .poll(() => viewSwitch().getState())
      .toMatchObject({ active: "source", status: { kind: "idle" } });
    const replaced = longDocument("Replaced", "Section");
    expect(
      lease.applyEdit({
        basedOnVersion: lease.getSnapshot().editVersion,
        patches: [{ start: 0, end: source.length, replacement: replaced }],
        origin: "source",
        history: "new",
      }).accepted,
    ).toBe(true);
    const thrown = new Error("Thrown by the test.");
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    vi.spyOn(controller, "applyPreparedSourceUpdate").mockImplementationOnce(() => {
      throw thrown;
    });
    viewSwitch().request("rendered");
    expect(viewSwitch().getState().status).toMatchObject({ kind: "preparing" });
    await expect
      .poll(() => viewSwitch().getState())
      .toMatchObject({
        active: "source",
        status: { kind: "failed", target: "rendered", error: thrown },
      });
    viewSwitch().retry();
    await expect
      .poll(() => viewSwitch().getState())
      .toMatchObject({ active: "rendered", status: { kind: "idle" } });
    expect(heading(controller)).toBe("Replaced");
    expect(screen.mainThreadParses).toEqual([]);
  });
});

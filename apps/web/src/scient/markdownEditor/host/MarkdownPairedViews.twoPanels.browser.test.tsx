import { render } from "../../../../test/render";
import "../../../index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";
import { RetainedSourceUndoContext } from "~/scient/fileSurfaces/retainedSourceUndo";

import { ScientMarkdownWorkspaceSurface } from "../ScientMarkdownWorkspaceSurface";
import type { MarkdownLedgerParser } from "../parsing/markdownLedgerWorker";
import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import { MarkdownPersistenceRegistry } from "../persistence/markdownPersistenceRegistry";
import { markdownViewGroup } from "../persistence/useMarkdownPersistenceLease";
import { scientMarkdownSchema } from "../prosemirror/schema";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import { followPreparedUpdates, heldParses, longDocument } from "./heldParses.testkit";
import { MarkdownPairedViews } from "./MarkdownPairedViews";
import type { MarkdownViewKind, MarkdownViewSwitch } from "./markdownViewSwitch";

/** One document open twice, as the side panel and the file dialog over it can have it. */
function openDocument(name: string, source: string) {
  const target = {
    environmentId: EnvironmentId.make(`two-panels-${name}`),
    cwd: `/two-panels-${name}`,
    relativePath: "notes.md",
  };
  const disk = { source, revision: "initial" };
  const hints = new Set<(reason: string) => void>();
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    createTransport: () => ({
      write: async (intent) => {
        disk.source = intent.source;
        disk.revision += "!";
        return { revision: disk.revision };
      },
      read: async () => ({ ...disk }),
      classifyFailure: () => "terminal",
      subscribe: ({ hint }) => {
        hints.add(hint);
        return () => hints.delete(hint);
      },
      project: () => {},
    }),
  });
  const initial = {
    relativePath: target.relativePath,
    contents: source,
    revision: disk.revision,
    byteLength: source.length,
    truncated: false,
  };
  const acquire = () => registry.acquire(target, initial, undefined, markdownViewGroup(name))!;
  return {
    target,
    disk,
    acquire,
    /** Another program writes the file. */
    changeOnDisk: (next: string) => {
      Object.assign(disk, { source: next, revision: `${disk.revision}*` });
      for (const hint of hints) hint("changed");
    },
  };
}

async function openPanel(
  document_: ReturnType<typeof openDocument>,
  kind: "panel" | "dialog",
  initial: MarkdownViewKind,
  container = document.createElement("div"),
  ledgerParser?: MarkdownLedgerParser,
) {
  const { target } = document_;
  const lease = document_.acquire();
  const mount = vi.spyOn(ScientMarkdownEditorView.prototype, "mount");
  let handle: MarkdownViewSwitch | null = null;
  container.style.cssText = "display:flex;width:800px;height:240px";
  container.dataset.testid = `two-panels-${kind}`;
  const screen = await render(
    <RetainedSourceUndoContext value={kind === "panel"}>
      <MarkdownPairedViews
        persistence={lease}
        requested={initial}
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
            ariaLabel={`Rendered ${kind}`}
            {...(ledgerParser ? { ledgerParser } : {})}
          />
        )}
        source={(binding) => (
          <MarkdownSourceSurface
            persistence={lease}
            viewBinding={binding}
            {...target}
            composerDraftTarget={{
              environmentId: target.environmentId,
              threadId: ThreadId.make(`two-panels-${kind}`),
            }}
            resolvedTheme="light"
            revealRequestId={0}
            wordWrap={false}
            onPostRender={() => {}}
          />
        )}
      />
    </RetainedSourceUndoContext>,
    { container, router: false },
  );
  const rich = () =>
    (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find((controller) =>
      container.contains(controller.view?.dom ?? null),
    ) ?? null;
  const source = () =>
    container
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLElement>('[data-content][contenteditable="true"]') ?? null;
  // Both panels' Source views have the file's name; an element would be clicked by that name,
  // which stops naming one when the other panel's view appears first.
  const clickSource = () =>
    userEvent.click(page.getByTestId(`two-panels-${kind}`).getByLabelText(target.relativePath));
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await screen[Symbol.asyncDispose]();
    lease.release();
  };
  return {
    lease,
    rich,
    source,
    clickSource,
    async show(next: MarkdownViewKind) {
      handle!.request(next);
      await expect
        .poll(() => handle!.getState())
        .toMatchObject({ active: next, status: { kind: "idle" } });
    },
    viewSwitch: () => handle!,
    close,
    [Symbol.asyncDispose]: close,
  };
}

type Panel = Awaited<ReturnType<typeof openPanel>>;

/** Types at the end of the first paragraph of the panel's Rendered view. */
async function typeInRendered(panel: Panel, text: string) {
  await expect.poll(panel.rich).not.toBeNull();
  const view = panel.rich()!.view!;
  const end = view.state.doc.child(0).nodeSize - 1;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
  view.focus();
  await userEvent.keyboard(text);
}

/** Types at the end of the first line of the panel's Source view. */
async function typeInSource(panel: Panel, text: string) {
  await expect.poll(panel.source).not.toBeNull();
  await panel.clickSource();
  await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{End}");
  await userEvent.keyboard(text);
}

/** Makes the first paragraph a heading, which its line break in the equation does not allow. */
async function makeRefusedHeading(panel: Panel) {
  await expect.poll(panel.rich).not.toBeNull();
  const view = panel.rich()!.view!;
  view.dispatch(
    view.state.tr.setBlockType(
      0,
      view.state.doc.firstChild!.nodeSize,
      scientMarkdownSchema.nodes.heading!,
      { level: 2 },
    ),
  );
  expect(panel.rich()!.session.pendingWriteback).not.toBeNull();
  expect(panel.lease.getPendingInput()).not.toBeNull();
}

const undo = () => userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
const redo = () => userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");

describe("one Markdown document open in the side panel and the file dialog", () => {
  it("shows each panel's typing in the other and keeps one undo order, byte for byte", async () => {
    const source = "שלום alpha\r\n\r\nSecond paragraph.\r\n";
    const document_ = openDocument("one-order", source);
    const text = (first: string) => source.replace("alpha", first);
    await using panel = await openPanel(document_, "panel", "source");
    await using dialog = await openPanel(document_, "dialog", "rendered");
    const draft = () => panel.lease.getSnapshot().draftSource;

    await typeInSource(panel, "1");
    await expect.poll(draft).toBe(text("alpha1"));
    await expect.poll(() => dialog.rich()?.view?.dom.textContent).toContain("alpha1");
    await typeInRendered(dialog, "2");
    await expect.poll(draft).toBe(text("alpha12"));
    await expect.poll(() => panel.source()?.textContent).toContain("alpha12");
    await typeInSource(panel, "3");
    await expect.poll(draft).toBe(text("alpha123"));

    // The dialog's undo takes the panel's last step back first, then its own, and shows each.
    dialog.rich()!.view!.focus();
    await undo();
    await expect.poll(draft).toBe(text("alpha12"));
    await expect.poll(() => dialog.rich()!.view!.dom.textContent).toContain("alpha12Second");
    await undo();
    await expect.poll(draft).toBe(text("alpha1"));
    await expect.poll(() => panel.source()?.textContent).not.toContain("alpha12");
    // The panel redoes what the dialog undid, and undoes everything.
    await panel.clickSource();
    await redo();
    await expect.poll(draft).toBe(text("alpha12"));
    await undo();
    await undo();
    await expect.poll(draft).toBe(source);
    await expect
      .poll(() => dialog.rich()!.view!.dom.textContent)
      .toBe("שלום alphaSecond paragraph.");
  });

  it("switches views in either panel without moving the other's, both on the newest text", async () => {
    const document_ = openDocument("switching", "alpha\n\nSecond paragraph.\n");
    await using panel = await openPanel(document_, "panel", "rendered");
    await using dialog = await openPanel(document_, "dialog", "rendered");
    const draft = () => panel.lease.getSnapshot().draftSource;
    let first = "alpha";
    for (const key of ["a", "b", "c"]) {
      await typeInRendered(dialog, key);
      first += key;
      await expect.poll(draft).toBe(`${first}\n\nSecond paragraph.\n`);
      await dialog.show("source");
      expect(panel.viewSwitch().getState().active).toBe("rendered");
      await typeInSource(dialog, key.toUpperCase());
      first += key.toUpperCase();
      await expect.poll(draft).toBe(`${first}\n\nSecond paragraph.\n`);
      await expect.poll(() => panel.rich()!.view!.dom.textContent).toContain(first);
      await typeInRendered(panel, ".");
      first += ".";
      await expect.poll(draft).toBe(`${first}\n\nSecond paragraph.\n`);
      await dialog.show("rendered");
      await expect.poll(() => dialog.rich()!.view!.dom.textContent).toContain(first);
    }
  });

  it("goes on after the dialog closes: its unsaved text, its undo and the save", async () => {
    const document_ = openDocument("closing", "alpha\n\nSecond paragraph.\n");
    await using panel = await openPanel(document_, "panel", "rendered");
    const dialog = await openPanel(document_, "dialog", "source");
    await typeInSource(dialog, " typed");
    await dialog.close();
    const draft = () => panel.lease.getSnapshot().draftSource;
    expect(draft()).toBe("alpha typed\n\nSecond paragraph.\n");
    await expect.poll(() => document_.disk.source, { timeout: 5_000 }).toBe(draft());
    await typeInRendered(panel, "!");
    await expect.poll(draft).toBe("alpha typed!\n\nSecond paragraph.\n");
    await undo();
    await expect.poll(draft).toBe("alpha typed\n\nSecond paragraph.\n");
    await undo();
    await expect.poll(draft).toBe("alpha\n\nSecond paragraph.\n");
    await expect.poll(() => document_.disk.source, { timeout: 5_000 }).toBe(draft());
  });

  it("takes an undo in the dialog before an outside change the panel is still preparing", async () => {
    const before = longDocument("Before");
    const after = longDocument("After", "Section");
    const document_ = openDocument("undo-first", before);
    const inPanel = heldParses();
    const inDialog = heldParses();
    await using panel = await openPanel(document_, "panel", "rendered", undefined, inPanel.parser);
    await using dialog = await openPanel(
      document_,
      "dialog",
      "rendered",
      undefined,
      inDialog.parser,
    );
    await expect.poll(() => [panel.rich(), dialog.rich()]).not.toContain(null);
    const { lease } = panel;
    // A document-wide step, saved: the file and the document agree on it.
    const { accepted } = lease.applyEdit({
      basedOnVersion: lease.getSnapshot().editVersion,
      patches: [{ start: 0, end: before.length, replacement: after }],
      origin: "source",
      history: "new",
    });
    expect(accepted).toBe(true);
    const shown = () => [panel, dialog].map((view) => view.rich()!.session.session.draftSource);
    await expect.poll(shown).toEqual([after, after]);
    await expect(lease.flushNow()).resolves.toBe(true);

    const panelPrepared = followPreparedUpdates(panel.rich()!.session);
    const dialogPrepared = followPreparedUpdates(dialog.rich()!.session);
    inPanel.hold();
    inDialog.hold();
    // It overlaps the step, so what is taken first decides which text the document has.
    const outside = longDocument("After", "Part");
    document_.changeOnDisk(outside);
    await expect
      .poll(() => [inPanel.state.waiting.length, inDialog.state.waiting.length])
      .toEqual([1, 1]);
    // The dialog has its result; the document still waits for the panel's.
    inDialog.finishHeld();
    await dialogPrepared();
    dialog.rich()!.view!.focus();
    await undo();
    await expect.poll(() => inDialog.state.waiting.length).toBe(1);
    inPanel.release();
    await panelPrepared();
    expect(lease.getSnapshot().draftSource).toBe(after);
    inDialog.release();
    // The writer's undo is taken, and the other program's text kept to restore.
    await expect.poll(() => lease.getSnapshot().recoverySource).toBe(outside);
    expect(lease.getSnapshot().draftSource).toBe(before);
    await expect.poll(shown).toEqual([before, before]);
  });

  it.each([
    { press: "undo", refusing: "the same view" },
    { press: "redo", refusing: "the other panel" },
  ])(
    "gives up a waiting $press once $refusing holds a refused edit",
    async ({ press, refusing }) => {
      const first = longDocument("First");
      const math = `Result \\(x\n+y\\).\n\n${longDocument("Second", "Section")}`;
      const document_ = openDocument(`refused-${press}`, first);
      const held = heldParses();
      await using panel = await openPanel(document_, "panel", "rendered", undefined, held.parser);
      await using dialog = await openPanel(document_, "dialog", "rendered");
      await expect.poll(() => [panel.rich(), dialog.rich()]).not.toContain(null);
      const { lease } = panel;
      const draft = () => lease.getSnapshot().draftSource;
      const shows = (text: string) =>
        expect
          .poll(() => [panel, dialog].map((view) => view.rich()!.session.session.draftSource))
          .toEqual([text, text]);
      const replaceAll = async (text: string) => {
        const { accepted } = lease.applyEdit({
          basedOnVersion: lease.getSnapshot().editVersion,
          patches: [{ start: 0, end: draft().length, replacement: text }],
          origin: "source",
          history: "new",
        });
        expect(accepted).toBe(true);
        await shows(text);
      };
      await replaceAll(math);
      if (press === "redo") {
        await replaceAll(first);
        expect(lease.undo({ origin: "source" }).applied).toBe(true);
        await shows(math);
      }
      await expect(lease.flushNow()).resolves.toBe(true);

      const prepared = followPreparedUpdates(panel.rich()!.session);
      held.hold();
      panel.rich()!.view!.focus();
      await (press === "undo" ? undo() : redo());
      expect(held.state.waiting.length).toBe(1);
      const refuser = refusing === "the same view" ? panel : dialog;
      await makeRefusedHeading(refuser);
      held.release();
      await prepared();
      refuser.rich()!.view!.focus();
      await undo();
      expect(lease.getPendingInput()).toBeNull();
      // An outside change comes after waiting presses, so it is taken as it is only without one.
      const outside = `${math}\nFrom outside.\n`;
      document_.changeOnDisk(outside);
      await expect.poll(draft).not.toBe(math);
      expect(draft()).toBe(outside);
    },
  );

  it.each(["rendered", "source", "source opened after it"] as const)(
    "takes over an edit the closed dialog could not write (panel in %s)",
    async (start) => {
      const math = "Result \\(x\n+y\\).";
      const text = (last: string) => `${math}\n\n${last}\n`;
      const document_ = openDocument(`held-${start}`, text("Following"));
      const view = start === "rendered" ? "rendered" : "source";
      const early = start.endsWith("after it")
        ? null
        : await openPanel(document_, "panel", "rendered");
      if (start === "source") {
        await expect.poll(early!.rich).not.toBeNull();
        await early!.show("source");
      }
      const dialog = await openPanel(document_, "dialog", "rendered");
      // An accepted edit the panel's dormant view has not shown, then one Rendered cannot write.
      await expect.poll(dialog.rich).not.toBeNull();
      const rich = dialog.rich()!.view!;
      rich.dispatch(
        rich.state.tr.setSelection(
          TextSelection.create(rich.state.doc, rich.state.doc.content.size - 1),
        ),
      );
      rich.focus();
      await userEvent.keyboard("!");
      await expect.poll(() => dialog.lease.getSnapshot().draftSource).toBe(text("Following!"));
      await makeRefusedHeading(dialog);
      await using panel = early ?? (await openPanel(document_, "panel", view));
      await dialog.close();
      const draft = () => panel.lease.getSnapshot().draftSource;
      expect(panel.lease.getPendingInput()).not.toBeNull();

      if (view === "source") await panel.show("rendered");
      await expect.poll(panel.rich).not.toBeNull();
      const controller = panel.rich()!;
      const shown = () => controller.view!.state.doc;
      // The edit is here as the writer left it, still not in the document.
      expect(shown().firstChild?.type.name).toBe("heading");
      expect(shown().lastChild?.textContent).toBe("Following!");
      expect(draft()).toBe(text("Following!"));
      // Undo takes it back first, then the accepted edit, in the document's one history.
      controller.view!.focus();
      await undo();
      await expect.poll(() => panel.lease.getPendingInput()).toBeNull();
      expect(shown().firstChild?.type.name).toBe("paragraph");
      expect(draft()).toBe(text("Following!"));
      await undo();
      await expect.poll(draft).toBe(text("Following"));
      await expect.poll(() => shown().lastChild?.textContent).toBe("Following");
      await redo();
      await expect.poll(draft).toBe(text("Following!"));
      // Both views take input again, and the file has the text.
      await panel.show("source");
      await typeInSource(panel, " More.");
      await expect.poll(draft).toBe(text("Following!").replace("(x", "(x More."));
      await expect.poll(() => document_.disk.source, { timeout: 5_000 }).toBe(draft());
    },
  );
});

describe("a Markdown document in a popped-out window", () => {
  it("knows its own focus: keeps a composing equation field and drops focus on a switch", async () => {
    const frame = document.createElement("iframe");
    frame.style.cssText = "width:820px;height:300px;border:0";
    document.body.append(frame);
    const popout = frame.contentDocument!;
    // As a thread pop-out does, so its nodes are made by this page.
    popout.createElement = document.createElement.bind(document);
    const container = document.createElement("div");
    popout.body.append(container);
    try {
      const document_ = openDocument("popout", "Line with $x^2$ math.\n\nSecond.\n");
      await using panel = await openPanel(document_, "panel", "rendered", container);
      await expect.poll(panel.rich).not.toBeNull();
      const controller = panel.rich()!;
      const view = controller.view!;
      let math = -1;
      view.state.doc.descendants((node, position) => {
        if (node.type.name === "inline_math") math = position;
      });
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, math)));
      const field = await vi.waitFor(() => {
        const found = view.dom.querySelector<HTMLTextAreaElement>(".scient-markdown-math-source");
        if (found === null) throw new Error("The equation field is not open yet.");
        return found;
      });
      field.focus();
      expect(popout.activeElement).toBe(field);
      field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      expect(controller.isComposing()).toBe(true);
      expect(panel.viewSwitch().request("source")).toBe("deferred");
      field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
      await expect
        .poll(() => panel.viewSwitch().getState())
        .toMatchObject({ active: "source", status: { kind: "idle" } });
      expect(view.dom.contains(popout.activeElement)).toBe(false);
    } finally {
      frame.remove();
    }
  });
});

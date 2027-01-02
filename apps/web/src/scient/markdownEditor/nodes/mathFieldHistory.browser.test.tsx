import { render } from "../../../../test/render";
import "../../../index.css";
import "../scient-markdown-editor.css";

import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";

import { ScientMarkdownWorkspaceSurface } from "../ScientMarkdownWorkspaceSurface";
import { MarkdownPairedViews } from "../host/MarkdownPairedViews";
import type { MarkdownViewSwitch } from "../host/markdownViewSwitch";
import { MarkdownPersistenceRegistry } from "../persistence/markdownPersistenceRegistry";
import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import type { ScientMarkdownExternalHistory } from "../prosemirror/plugins";
import { minimalSourcePatch, type ScientUserSourceChange } from "../prosemirror/session";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import { act } from "../../../../test/render";

/**
 * Undo and redo typed in an equation's field go through the document's one history: the field
 * keeps no steps of its own and writes nothing when it replays one.
 */

const UNDO = "{ControlOrMeta>}z{/ControlOrMeta}";
const REDO = "{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}";

/** Rendered paired with Source on one persistence lease: the document's shared history. */
async function renderPaired(name: string, source: string) {
  const target = {
    environmentId: EnvironmentId.make(`math-history-${name}`),
    cwd: `/math-history-${name}`,
    relativePath: "notes.md",
  };
  let disk = { source, revision: "initial" };
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    createTransport: () => ({
      write: async (intent) => {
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
    contents: source,
    revision: disk.revision,
    byteLength: source.length,
    truncated: false,
  })!;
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
        />
      )}
      source={(binding) => (
        <MarkdownSourceSurface
          persistence={lease}
          viewBinding={binding}
          {...target}
          composerDraftTarget={{
            environmentId: target.environmentId,
            threadId: ThreadId.make(`math-history-${name}`),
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
  await expect
    .poll(() => handle?.getState())
    .toMatchObject({ active: "rendered", status: { kind: "idle" } });
  const controller = (mount.mock.instances as unknown as ScientMarkdownEditorView[]).find(
    (candidate) => candidate.view?.dom.isConnected,
  )!;
  return {
    lease,
    view: controller.view!,
    source: () => lease.getSnapshot().draftSource,
    /** The file changes on disk, as another program would change it. */
    setDisk: (next: string) => {
      disk = { source: next, revision: `${disk.revision}+disk` };
    },
    viewSwitch: () => handle!,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      lease.release();
      mount.mockRestore();
    },
  };
}

function createFixture() {
  const stack = new AsyncDisposableStack();
  return {
    stack,
    async [Symbol.asyncDispose]() {
      await act(async () => {
        await stack.disposeAsync();
      });
    },
  };
}

/** A Rendered editor with ProseMirror's own history (not paired with Source). */
function mountStandalone(
  fixture: ReturnType<typeof createFixture>,
  source: string,
  history?: SourceHistory,
) {
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "r0",
    ariaLabel: "Document",
    mode: "write",
    onUserSourceChange: history ? (_source, change) => history.record(change) : vi.fn(),
    ...(history ? { history } : {}),
  });
  history?.bind(controller);
  fixture.stack.defer(() => controller.destroy());
  const host = document.createElement("div");
  host.style.cssText = "width:600px;";
  document.body.append(host);
  fixture.stack.defer(() => host.remove());
  const view = controller.mount(host);
  return { controller, view, source: () => controller.session.session.draftSource };
}

/**
 * A history kept as whole sources, as a host keeps one: each step is shown as an outside update
 * (which rebuilds the equation when its block's own attributes change too), then the selection
 * goes to the end of the change.
 */
class SourceHistory implements ScientMarkdownExternalHistory {
  private readonly done: string[] = [];
  private readonly undone: string[] = [];
  private controller: ScientMarkdownEditorView | null = null;
  bind(controller: ScientMarkdownEditorView) {
    this.controller = controller;
  }
  record(change: ScientUserSourceChange) {
    if (!change.addToHistory) return;
    this.done.push(change.basedOnSource);
    this.undone.length = 0;
  }
  /** The last two edits become one step. */
  joinLast() {
    this.done.pop();
  }
  undo = () => this.step(this.done, this.undone);
  redo = () => this.step(this.undone, this.done);
  canUndo = () => this.done.length > 0;
  canRedo = () => this.undone.length > 0;
  subscribe = () => () => {};
  private step(from: string[], to: string[]): boolean {
    const controller = this.controller!;
    const view = controller.view!;
    const target = from.pop();
    if (target === undefined) return false;
    const current = controller.session.session.draftSource;
    to.push(current);
    const patch = minimalSourcePatch(current, target);
    const prepared = controller.session.prepareSourceUpdate({
      previousSource: current,
      source: target,
      patches: [patch],
      editVersion: controller.session.session.editVersion + 1,
    } as unknown as MarkdownExternalUpdate);
    if (prepared.kind !== "ready") return false;
    if (!controller.applyPreparedSourceUpdate(prepared, { patches: [patch] })) return false;
    const end = patch.start + patch.replacement.length;
    const selection = controller.session.documentSelectionForSourceSelection(end, end)!;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, selection.anchor))
        .setMeta("addToHistory", false),
    );
    return true;
  }
}

/** Puts the caret in the prose right after `text`'s first occurrence and focuses the editor. */
async function caretAfter(view: EditorView, text: string) {
  let found = -1;
  view.state.doc.descendants((node, position) => {
    if (found < 0 && node.isText) {
      const at = node.text!.indexOf(text);
      if (at >= 0) found = position + at + text.length;
    }
    return found < 0;
  });
  expect(found).toBeGreaterThan(0);
  await act(() => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, found)));
    view.focus();
  });
}

function mathField(view: EditorView): HTMLTextAreaElement {
  return view.dom.querySelector<HTMLTextAreaElement>("textarea.scient-markdown-math-source")!;
}

/** The equation field the writer is in (a step may rebuild it): its text and selection. */
function focusedField(view: EditorView) {
  const field = mathField(view);
  return document.activeElement === field && !field.hidden
    ? [field.value, field.selectionStart, field.selectionEnd]
    : null;
}

/** Opens the equation as the writer does: a click on it, caret at the end of its TeX. */
async function clickEquation(view: EditorView) {
  // Typeset first: the click's locator must not name the source stand-in KaTeX replaces.
  // The equation reads "valid" before React has drawn it, and the click finds its target by the
  // drawn text, so wait for the drawing of the field's own TeX.
  const typeset = () => {
    const drawn = view.dom.querySelector<HTMLElement>(
      ".scient-markdown-math[data-scient-markdown-math-validity='valid'] .scient-markdown-math-render:has(.katex)",
    );
    return drawn?.querySelector("annotation")?.textContent === mathField(view).value ? drawn : null;
  };
  await expect.poll(typeset).not.toBeNull();
  await userEvent.click(typeset()!);
  expect(document.activeElement).toBe(mathField(view));
}

describe("undo and redo in an equation's field", () => {
  it("steps through prose and TeX edits once each with the shared history, writing nothing", async () => {
    const source = "שלום עולם $a+b$ סוף\n";
    const withZ = "שלוםZ עולם $a+b$ סוף\n";
    const withBoth = "שלוםZ עולם $a+bX$ סוף\n";
    await using screen = await renderPaired("prose-then-tex", source);
    await caretAfter(screen.view, "שלום");
    await userEvent.keyboard("Z");
    await expect.poll(screen.source).toBe(withZ);
    await clickEquation(screen.view);
    await userEvent.keyboard("X");
    await expect.poll(screen.source).toBe(withBoth);

    // The TeX edit goes, and the writer stays in the field with the caret where X was.
    await userEvent.keyboard(UNDO);
    await expect.poll(screen.source).toBe(withZ);
    expect(focusedField(screen.view)).toEqual(["a+b", 3, 3]);
    // Then the prose edit, not X again; the editor keeps the keyboard.
    await userEvent.keyboard(UNDO);
    await expect.poll(screen.source).toBe(source);
    expect(screen.lease.getSnapshot().canUndo).toBe(false);
    expect(screen.view.dom.contains(document.activeElement)).toBe(true);
    // Redo brings back both, in order; replaying wrote no step of its own.
    await userEvent.keyboard(REDO);
    await expect.poll(screen.source).toBe(withZ);
    await userEvent.keyboard(REDO);
    await expect.poll(screen.source).toBe(withBoth);
    expect(screen.lease.getSnapshot().canRedo).toBe(false);
    await userEvent.keyboard(UNDO);
    await expect.poll(screen.source).toBe(withZ);
  });

  it("undoes and redoes each accepted TeX edit in the field, caret following", async () => {
    const source = "Text $a$ end\n";
    await using screen = await renderPaired("tex-steps", source);
    await clickEquation(screen.view);
    await userEvent.keyboard("bc");
    await expect.poll(screen.source).toBe("Text $abc$ end\n");
    await userEvent.keyboard(UNDO);
    await expect.poll(screen.source).toBe("Text $ab$ end\n");
    await userEvent.keyboard(UNDO);
    await expect.poll(screen.source).toBe(source);
    expect(focusedField(screen.view)).toEqual(["a", 1, 1]);
    await userEvent.keyboard(REDO);
    await expect.poll(screen.source).toBe("Text $ab$ end\n");
    expect(focusedField(screen.view)).toEqual(["ab", 2, 2]);
    // Typing after an undo continues from the shown TeX.
    await userEvent.keyboard("Q");
    await expect.poll(screen.source).toBe("Text $abQ$ end\n");
  });

  it("works the same with the editor's own history when not paired", async () => {
    await using fixture = createFixture();
    const source = "Prose here $a+b$ end\n";
    const t = mountStandalone(fixture, source);
    await caretAfter(t.view, "Prose");
    await userEvent.keyboard("Z");
    expect(t.source()).toBe("ProseZ here $a+b$ end\n");
    await clickEquation(t.view);
    await userEvent.keyboard("X");
    expect(t.source()).toBe("ProseZ here $a+bX$ end\n");
    await userEvent.keyboard(UNDO);
    expect(t.source()).toBe("ProseZ here $a+b$ end\n");
    expect(focusedField(t.view)).toEqual(["a+b", 3, 3]);
    await userEvent.keyboard(UNDO);
    expect(t.source()).toBe(source);
    await userEvent.keyboard(REDO);
    await userEvent.keyboard(REDO);
    expect(t.source()).toBe("ProseZ here $a+bX$ end\n");
  });

  it.each([
    ["changed", false],
    ["rebuilt", true],
  ])("stays in the equation a step %s, then leaves it for a step elsewhere", async (_, rebuilt) => {
    await using fixture = createFixture();
    const prefix = rebuilt ? "# " : "";
    const source = `${prefix}שלום עולם $a+b$ סוף\n`;
    const history = new SourceHistory();
    const t = mountStandalone(fixture, source, history);
    await caretAfter(t.view, "שלום");
    await userEvent.keyboard("Z");
    await clickEquation(t.view);
    await userEvent.keyboard("X");
    expect(t.source()).toBe(`${prefix}שלוםZ עולם $a+bX$ סוף\n`);
    if (rebuilt) {
      // The same step also changed the heading's level, so undoing it replaces the block.
      const { attrs } = t.view.state.doc.child(0);
      await act(() =>
        t.view.dispatch(t.view.state.tr.setNodeMarkup(0, undefined, { ...attrs, level: 2 })),
      );
      history.joinLast();
      expect(t.source()).toBe("## שלוםZ עולם $a+bX$ סוף\n");
      await clickEquation(t.view);
    }
    const opened = mathField(t.view);
    await userEvent.keyboard(UNDO);
    expect(t.source()).toBe(`${prefix}שלוםZ עולם $a+b$ סוף\n`);
    // The field is open and focused, with the caret where X was; the next key goes in it.
    expect(mathField(t.view) === opened).toBe(!rebuilt);
    expect(focusedField(t.view)).toEqual(["a+b", 3, 3]);
    await userEvent.keyboard("Y");
    expect(t.source()).toBe(`${prefix}שלוםZ עולם $a+bY$ סוף\n`);
    await userEvent.keyboard(UNDO);
    await userEvent.keyboard(UNDO);
    expect(t.source()).toBe(source);
    expect(focusedField(t.view)).toBeNull();
    expect(t.view.hasFocus()).toBe(true);
    // Y replaced X in the history, so redo brings Z back and stops there.
    await userEvent.keyboard(REDO);
    await userEvent.keyboard(REDO);
    expect(t.source()).toBe(`${prefix}שלוםZ עולם $a+bY$ סוף\n`);
    expect(history.canRedo()).toBe(false);
  });
});

describe("outside changes to an equation being edited", () => {
  it("keeps the writer in the field when the file changes on disk, and history goes on", async () => {
    const source = "שלום עולם $a+b$ סוף\n";
    await using screen = await renderPaired("disk-change", source);
    await clickEquation(screen.view);
    mathField(screen.view).setSelectionRange(2, 2);
    // Another program turns `b` into `c!` and adds a line; the Rendered view adopts it.
    screen.setDisk("שלום עולם $a+c!$ סוף\n\nAdded.\n");
    expect(await screen.lease.refresh()).toBe(true);
    await expect.poll(screen.source).toBe("שלום עולם $a+c!$ סוף\n\nAdded.\n");
    expect(focusedField(screen.view)).toEqual(["a+c!", 2, 2]);
    // The next key goes into the new TeX, and undo takes back only that key, in the field.
    await userEvent.keyboard("Y");
    await expect.poll(screen.source).toBe("שלום עולם $a+Yc!$ סוף\n\nAdded.\n");
    await userEvent.keyboard(UNDO);
    await expect.poll(screen.source).toBe("שלום עולם $a+c!$ סוף\n\nAdded.\n");
    expect(focusedField(screen.view)).toEqual(["a+c!", 2, 2]);
    // Switching still works from the field.
    expect(screen.viewSwitch().request("source")).toBe("switched");
  });

  it("shows them in the focused field, so the next key keeps them", async () => {
    await using fixture = createFixture();
    const t = mountStandalone(fixture, "Text $a+b$ end\n");
    await clickEquation(t.view);
    const field = mathField(t.view);
    // The caret after "a+"; an outside change turns `b` into `c` and adds `!` at the end.
    field.setSelectionRange(2, 2);
    const previousSource = t.source();
    const patches = [{ start: 8, end: 9, replacement: "c!" }];
    const prepared = t.controller.session.prepareSourceUpdate({
      previousSource,
      source: "Text $a+c!$ end\n",
      patches,
      editVersion: t.controller.session.session.editVersion + 1,
    } as unknown as MarkdownExternalUpdate);
    expect(prepared.kind).toBe("ready");
    if (prepared.kind !== "ready") return;
    await act(() =>
      expect(t.controller.applyPreparedSourceUpdate(prepared, { patches })).toBe(true),
    );
    expect(focusedField(t.view)).toEqual(["a+c!", 2, 2]);
    await userEvent.keyboard("Y");
    expect(t.source()).toBe("Text $a+Yc!$ end\n");
  });

  it("merges an input method's text with a change that came while it composed", async () => {
    await using fixture = createFixture();
    const t = mountStandalone(fixture, "Text $a+b$ end\n");
    await clickEquation(t.view);
    const field = mathField(t.view);
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    field.value = "a+bש";
    field.setSelectionRange(4, 4);
    // An update applied mid-composition (the host defers them; this one is forced through).
    await act(() =>
      t.view.dispatch(
        t.view.state.tr.setNodeAttribute(t.view.state.selection.from, "tex", "x a+b"),
      ),
    );
    expect(field.value).toBe("a+bש");
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ש" }));
    expect(t.source()).toBe("Text $x a+bש$ end\n");
    expect([field.value, field.selectionStart]).toEqual(["x a+bש", 6]);
  });
});

import {
  DocumentPersistenceCoordinator,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import {
  createMarkdownSourceLedger,
  reconcileMarkdown,
  type MarkdownReconciliation,
} from "@scientfactory/scient-markdown";
import { mSource } from "gt-react";
import { TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "../../../index.css";
import "../scient-markdown-editor.css";
import { act } from "../../../../test/render";
import {
  MarkdownLedgerCancelledError,
  type MarkdownLedgerParser,
} from "../parsing/markdownLedgerWorker";
import {
  coordinatorHistoryLeaseMembers,
  type MarkdownPersistenceLease,
} from "../persistence/markdownPersistenceRegistry";
import type { ScientUserSourceChange } from "../prosemirror/session";
import { ScientMarkdownEditorView } from "../prosemirror/view";
import {
  narrowRenderedPatches,
  renderedEditHistoryOptions,
  renderedViewHistory,
  type RenderedHistoryDirection,
} from "./renderedHistory";
import { createRenderedUpdates, type RenderedUpdates } from "./renderedUpdates";
import {
  longParagraph,
  REFUSED_MARKER,
  refusingLedgerParser,
} from "./refusingLedgerParser.testkit";

/**
 * Rendered's undo and redo through the document's one history, planned and taken only once
 * Rendered can show the step: the accepted text and the view never disagree, nothing is thrown
 * from a key, the caret (also in an equation's field) and focus come back, and typing during a
 * long parse is never lost or moved.
 */

/** The lease members Rendered's edits and history use, bound to one coordinator. */
function historyLease(
  coordinator: DocumentPersistenceCoordinator<MarkdownReconciliation>,
): MarkdownPersistenceLease {
  const members: Partial<MarkdownPersistenceLease> = {
    getSnapshot: coordinator.getSnapshot,
    subscribe: coordinator.subscribe,
    getPendingInput: () => null,
    change: (source, version, options) => coordinator.change(source, version, options),
    applyEdit: (edit) => coordinator.applyEdit(edit),
    ...coordinatorHistoryLeaseMembers(coordinator),
  };
  // A fixture: the members a paired Rendered view never calls are left out.
  return members as MarkdownPersistenceLease;
}

/** A parser whose whole parses wait until the test lets them finish. */
function heldParser() {
  const waiting: Array<() => void> = [];
  let aborted = 0;
  const parser: MarkdownLedgerParser = {
    usesWorker: true,
    parse: (source, signal) =>
      new Promise((resolve, reject) => {
        const abort = () => {
          aborted += 1;
          reject(new MarkdownLedgerCancelledError("cancelled"));
        };
        if (signal?.aborted) return abort();
        signal?.addEventListener("abort", abort, { once: true });
        waiting.push(() => {
          try {
            resolve(createMarkdownSourceLedger(source));
          } catch (error) {
            reject(error);
          }
        });
      }),
  } as MarkdownLedgerParser;
  return {
    parser,
    get waiting() {
      return waiting.length;
    },
    /** Parses the caller gave up. */
    get aborted() {
      return aborted;
    },
    /** Lets every parse asked for so far finish. */
    release: () => {
      while (waiting.length > 0) waiting.shift()!();
    },
  };
}

function createFixture() {
  const stack = new AsyncDisposableStack();
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => errors.push(event.error);
  const onRejection = (event: PromiseRejectionEvent) => errors.push(event.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  stack.defer(() => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  });
  return {
    stack,
    errors,
    async [Symbol.asyncDispose]() {
      await act(async () => {
        await stack.disposeAsync();
      });
    },
  };
}
type Fixture = ReturnType<typeof createFixture>;

interface MountOptions {
  /** Edits made in Source before Rendered opens: each its own undo step. */
  readonly sourceSteps?: ReadonlyArray<DocumentSourcePatch>;
  readonly ledgerParser?: MarkdownLedgerParser;
}

/** Active Rendered over one document, wired as the paired surface wires it. */
function mount(fixture: Fixture, initial: string, options: MountOptions = {}) {
  const disk = { source: initial, revision: "r0" };
  let writes = 0;
  // A burst of typing is one undo step even if the browser runner stalls between keys.
  let editTime = 0;
  const coordinator = new DocumentPersistenceCoordinator<MarkdownReconciliation>({
    now: () => (editTime += 50),
    reconcile: reconcileMarkdown,
    source: initial,
    revision: "r0",
    write: async (intent) => {
      writes += 1;
      Object.assign(disk, { source: intent.source, revision: `w${writes}` });
      return { revision: disk.revision };
    },
    read: async () => ({ ...disk }),
    classifyFailure: () => "terminal",
  });
  fixture.stack.defer(() => {
    coordinator.dispose();
  });
  const lease = historyLease(coordinator);
  for (const patch of options.sourceSteps ?? []) {
    const outcome = lease.applyEdit({
      basedOnVersion: lease.getSnapshot().editVersion,
      patches: [patch],
      origin: "source",
      history: "new",
    });
    expect(outcome.accepted).toBe(true);
  }
  let shownVersion = lease.getSnapshot().editVersion;
  const handOff = vi.fn<(direction: RenderedHistoryDirection, basedOnVersion: number) => void>();
  let controller: ScientMarkdownEditorView | null = null;
  let updates: RenderedUpdates | null = null;
  const history = renderedViewHistory({
    controller: () => controller,
    updates: () => updates,
    persistence: () => lease,
    isActive: () => true,
    onShown: (version) => {
      shownVersion = version;
    },
    handOff,
  });
  fixture.stack.defer(() => history.dispose());
  // As ScientMarkdownWorkspaceSurface records Rendered's own edits.
  const onUserSourceChange = (source: string, change: ScientUserSourceChange) => {
    if (lease.getSnapshot().draftSource === change.basedOnSource) {
      const patches = narrowRenderedPatches(change.basedOnSource, change.patches);
      const outcome = lease.applyEdit({
        basedOnVersion: shownVersion,
        patches,
        ...renderedEditHistoryOptions(change, patches),
      });
      if (outcome.accepted && change.historyIntent?.close === true) lease.closeHistoryGroup();
    } else {
      lease.change(source, shownVersion, { origin: "rendered" });
    }
    const snapshot = lease.getSnapshot();
    shownVersion = snapshot.editVersion;
    controller?.synchronizePersistence(snapshot);
  };
  controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source: lease.getSnapshot().draftSource,
    revision: "r0",
    ariaLabel: "Document",
    mode: "write",
    onUserSourceChange,
    history,
    ...(options.ledgerParser ? { ledgerParser: options.ledgerParser } : {}),
  });
  const editor = controller;
  fixture.stack.defer(() => editor.destroy());
  const editorUpdates = createRenderedUpdates(editor);
  updates = editorUpdates;
  fixture.stack.defer(() => editorUpdates.dispose());
  const scroller = document.createElement("div");
  scroller.style.cssText = "height:400px;width:600px;overflow-y:auto;";
  const host = document.createElement("div");
  scroller.append(host);
  document.body.append(scroller);
  fixture.stack.defer(() => scroller.remove());
  const view = editor.mount(host);
  // As the surface shows an outside change it accepted (richExternalProjection, here at once).
  const stopFollowing = lease.subscribeChanges((change) => {
    if (change.kind !== "external") return;
    const snapshot = lease.getSnapshot();
    shownVersion = snapshot.editVersion;
    editor.synchronizePersistence(snapshot);
  });
  fixture.stack.defer(() => {
    stopFollowing();
  });
  return {
    coordinator,
    disk,
    history,
    lease,
    /** An outside change waiting for its turn, and how often it had one. */
    outsideChange: () => {
      const ended = vi.fn();
      editorUpdates.run("outside", { round: () => null, show: () => "done", ended });
      return ended;
    },
    /** The view waits to show a newer document, as `richCatchUp` does; call the result to end it. */
    waitForDocument: () => {
      editorUpdates.run("document", { round: () => "wait", show: () => "done", ended: () => {} });
      return () => editorUpdates.stop("document");
    },
    controller: editor,
    view,
    handOff,
    shown: () => editor.session.session.draftSource,
    shownVersion: () => shownVersion,
    /** As the surface's effect brings in a change Rendered did not make (`synchronizePersistence`). */
    catchUp: () => {
      const snapshot = lease.getSnapshot();
      shownVersion = snapshot.editVersion;
      editor.synchronizePersistence(snapshot);
    },
    /** Puts the caret at a source offset, inside a nested field when it falls in one, and focuses. */
    caretAt: async (offset: number) => {
      await act(() => {
        editor.applyViewAnchor(
          { selection: { anchor: offset, head: offset }, top: null },
          scroller,
        );
        editor.focus();
      });
    },
  };
}

const undoKey = () => userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
const redoKey = () => userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");

/** Over the length Rendered parses on the main thread: a heading and 300 paragraphs. */
function longDocument(title: string, word = "Paragraph"): string {
  const paragraphs = Array.from(
    { length: 300 },
    (_, i) => `${word} ${i} carries enough words to make the document long quickly.`,
  );
  return `# ${title}\n\n${paragraphs.join("\n\n")}\n`;
}

describe("Rendered undo and redo through the document's history", () => {
  it("takes a typed step back and forth byte for byte, CRLF and Hebrew, caret and focus kept", async () => {
    await using fixture = createFixture();
    const source = "# כותרת\r\n\r\nשלום עולם\r\n\r\nEnd\r\n";
    const t = mount(fixture, source);
    const end = source.indexOf("\r\n\r\nEnd");
    await t.caretAt(end);
    await userEvent.keyboard(" חדש");
    const typed = source.slice(0, end) + " חדש" + source.slice(end);
    expect(t.lease.getSnapshot().draftSource).toBe(typed);

    await undoKey();
    expect(t.lease.getSnapshot().draftSource).toBe(source);
    expect(t.shown()).toBe(source);
    expect(t.shownVersion()).toBe(t.lease.getSnapshot().editVersion);
    expect(document.activeElement).toBe(t.view.dom);

    await redoKey();
    expect(t.lease.getSnapshot().draftSource).toBe(typed);
    expect(t.shown()).toBe(typed);
    // The caret is where the redone text ends: the next key continues it.
    await userEvent.keyboard("!");
    expect(t.lease.getSnapshot().draftSource).toBe(
      source.slice(0, end) + " חדש!" + source.slice(end),
    );
    expect(t.shown()).toBe(t.lease.getSnapshot().draftSource);
    expect(fixture.errors).toEqual([]);
  });

  it("hands a step into text Rendered cannot show to Source, taking nothing and throwing nothing", async () => {
    await using fixture = createFixture();
    const refusing = refusingLedgerParser();
    const paragraph = longParagraph();
    const end = paragraph.length;
    // The first Source step makes text the parser refuses; the second fixes it.
    const t = mount(fixture, `${paragraph}\n`, {
      ledgerParser: refusing.parser,
      sourceSteps: [
        { start: end, end, replacement: REFUSED_MARKER },
        { start: end, end: end + REFUSED_MARKER.length, replacement: "u" },
      ],
    });
    const before = t.lease.getSnapshot();
    expect(before.draftSource).toBe(`${paragraph}u\n`);
    await t.caretAt(before.draftSource.length);

    await undoKey();
    // Nothing was taken: the document and Rendered still agree, and Source got the step.
    await expect.poll(() => t.handOff.mock.calls.length).toBe(1);
    expect(t.handOff).toHaveBeenCalledWith("undo", before.editVersion);
    expect(refusing.refused).toBe(1);
    expect(t.lease.getSnapshot().draftSource).toBe(before.draftSource);
    expect(t.lease.getSnapshot().editVersion).toBe(before.editVersion);
    expect(t.shown()).toBe(before.draftSource);
    expect(t.lease.getSnapshot().canUndo).toBe(true);
    // Without a switch (this fixture has none) the writer keeps typing in Rendered, nothing lost.
    expect(document.activeElement).toBe(t.view.dom);
    await userEvent.keyboard("Q");
    expect(t.lease.getSnapshot().draftSource).toBe(`${paragraph}uQ\n`);
    expect(t.shown()).toBe(t.lease.getSnapshot().draftSource);
    expect(fixture.errors).toEqual([]);
  });

  it.each([
    { moment: "the document takes it", when: (_shown: string, taken: string) => taken === "one\n" },
    { moment: "Rendered shows it", when: (shown: string) => shown === "one\n" },
  ])("takes a step once, throwing nothing, when an observer edits as $moment", async ({ when }) => {
    await using fixture = createFixture();
    const t = mount(fixture, "one\n", { sourceSteps: [{ start: 3, end: 3, replacement: " two" }] });
    const before = t.lease.getSnapshot();
    await t.caretAt(before.draftSource.length - 1);
    // A snapshot the view publishes during the step makes an edit of its own.
    let armed = true;
    const stopObserving = t.controller.subscribe(() => {
      const { draftSource, editVersion } = t.lease.getSnapshot();
      if (!armed || !when(t.shown(), draftSource)) return;
      armed = false;
      t.lease.applyEdit({
        basedOnVersion: editVersion,
        patches: [{ start: 0, end: 0, replacement: "Z" }],
        origin: "source",
        history: "new",
      });
    });
    fixture.stack.defer(stopObserving);

    await undoKey();
    expect(armed).toBe(false);
    expect(fixture.errors).toEqual([]);
    // The document took the step once, then the observer's edit on top of it.
    expect(t.lease.getSnapshot().draftSource).toBe("Zone\n");
    expect(t.lease.getSnapshot().editVersion).toBe(before.editVersion + 2);
    // Rendered shows the step at the version it has; what came after is the surface's to show.
    expect(t.shown()).toBe("one\n");
    expect(t.shownVersion()).toBe(before.editVersion + 1);
    t.catchUp();
    await t.caretAt(t.lease.getSnapshot().draftSource.length - 1);
    await userEvent.keyboard("!");
    expect(t.lease.getSnapshot().draftSource).toBe("Zone!\n");
    expect(t.shown()).toBe("Zone!\n");
    expect(fixture.errors).toEqual([]);
  });

  it("takes a document-wide step only once its parse is shown, with later undos in order", async () => {
    await using fixture = createFixture();
    const parser = heldParser();
    const original = longDocument("Before");
    const edited = original.replace("Paragraph 3 ", "Paragraph three ");
    const replaced = longDocument("After", "Section");
    const t = mount(fixture, original, {
      ledgerParser: parser.parser,
      sourceSteps: [
        {
          start: original.indexOf("3 carries"),
          end: original.indexOf("3 carries") + 1,
          replacement: "three",
        },
        { start: 0, end: edited.length, replacement: replaced },
      ],
    });
    const atReplaced = t.lease.getSnapshot();
    expect(atReplaced.draftSource).toBe(replaced);
    await t.caretAt(10);

    await undoKey();
    // Waiting for the parse: nothing taken, the view and the document still agree.
    expect(parser.waiting).toBeGreaterThan(0);
    expect(t.lease.getSnapshot().editVersion).toBe(atReplaced.editVersion);
    expect(t.shown()).toBe(replaced);
    // A second undo waits behind the first.
    await undoKey();
    expect(t.lease.getSnapshot().editVersion).toBe(atReplaced.editVersion);

    parser.release();
    await expect.poll(() => t.lease.getSnapshot().draftSource).toBe(original);
    expect(t.shown()).toBe(original);
    expect(t.shownVersion()).toBe(t.lease.getSnapshot().editVersion);
    expect(document.activeElement).toBe(t.view.dom);
    expect(fixture.errors).toEqual([]);
  });

  it("puts a key typed while a step waits on the screen text, and gives the step up", async () => {
    await using fixture = createFixture();
    const parser = heldParser();
    const original = longDocument("Before");
    const replaced = longDocument("After", "Section");
    const t = mount(fixture, original, {
      ledgerParser: parser.parser,
      sourceSteps: [{ start: 0, end: original.length, replacement: replaced }],
    });
    const heading = "# After".length;
    await t.caretAt(heading);

    await undoKey();
    expect(parser.waiting).toBeGreaterThan(0);
    await userEvent.keyboard("Z");
    const typed = replaced.slice(0, heading) + "Z" + replaced.slice(heading);
    expect(t.lease.getSnapshot().draftSource).toBe(typed);
    expect(t.shown()).toBe(typed);

    // The waiting step gave way at once: its parse was stopped, nothing is left to take.
    expect(parser.aborted).toBe(1);
    parser.release();
    // The writer's key stays, where it was typed; the step that waited was not taken.
    expect(t.lease.getSnapshot().draftSource).toBe(typed);
    expect(t.shown()).toBe(typed);
    // The next undo takes back that key (a bounded step, shown at once).
    await undoKey();
    expect(t.lease.getSnapshot().draftSource).toBe(replaced);
    expect(t.shown()).toBe(replaced);
    expect(fixture.errors).toEqual([]);
  });

  it("plans a waiting step again after an outside change, keeping that change", async () => {
    await using fixture = createFixture();
    const parser = heldParser();
    const original = longDocument("Before");
    const body = original.indexOf("\n\n") + 2;
    const replaced = original.slice(0, body) + longDocument("After", "Section").slice(body - 1);
    const t = mount(fixture, original, {
      ledgerParser: parser.parser,
      sourceSteps: [{ start: body, end: original.length, replacement: replaced.slice(body) }],
    });
    await act(() => t.coordinator.flushNow());
    expect(t.disk.source).toBe(replaced);
    await t.caretAt(original.length - 2);

    await undoKey();
    expect(parser.waiting).toBe(1);
    // Someone else retitles the file meanwhile; the document takes it and Rendered shows it.
    Object.assign(t.disk, {
      source: replaced.replace("# Before", "# Before, retitled"),
      revision: "d1",
    });
    await act(() => t.coordinator.refresh());
    expect(t.lease.getSnapshot().draftSource).toBe(t.disk.source);
    expect(t.shown()).toBe(t.disk.source);

    // The waiting plan is outdated: planned again on the newest text and taken. The parse it
    // waited for is kept, so the retitled text needs only a window parse.
    parser.release();
    const expected = original.replace("# Before", "# Before, retitled");
    await expect.poll(() => t.lease.getSnapshot().draftSource).toBe(expected);
    expect(t.shown()).toBe(expected);
    expect(parser.waiting).toBe(0);
    expect(fixture.errors).toEqual([]);
  });

  it("gives a waiting step up when Source undoes and redoes meanwhile", async () => {
    await using fixture = createFixture();
    const parser = heldParser();
    const original = longDocument("Before");
    const replaced = longDocument("After", "Section");
    const t = mount(fixture, original, {
      ledgerParser: parser.parser,
      sourceSteps: [{ start: 0, end: original.length, replacement: replaced }],
    });
    await t.caretAt(10);
    await undoKey();
    expect(parser.waiting).toBe(1);
    // The writer went to Source, which is not waiting for a parse, and changed their mind there.
    expect(t.lease.undo({ origin: "source" }).applied).toBe(true);
    expect(t.lease.redo({ origin: "source" }).applied).toBe(true);
    await act(() => t.catchUp());
    // The press was for the step Source took: another one is never undone in its place.
    expect(parser.aborted).toBe(1);
    parser.release();
    await act(() => Promise.resolve());
    expect(t.lease.getSnapshot().draftSource).toBe(replaced);
    expect(t.shown()).toBe(replaced);
    expect(fixture.errors).toEqual([]);
  });

  it("lets an outside change have its turn only after the waiting and queued steps", async () => {
    await using fixture = createFixture();
    const parser = heldParser();
    const original = longDocument("Before");
    const replaced = longDocument("After", "Section");
    const t = mount(fixture, original, {
      ledgerParser: parser.parser,
      sourceSteps: [{ start: 0, end: original.length, replacement: replaced }],
    });
    await t.caretAt(10);
    await undoKey();
    await redoKey();
    expect(parser.waiting).toBe(1);
    const outside = t.outsideChange();
    expect(outside).not.toHaveBeenCalled();
    const drafts = [t.lease.getSnapshot().draftSource];
    const stopRecording = t.lease.subscribe(() => {
      const draft = t.lease.getSnapshot().draftSource;
      if (drafts.at(-1) !== draft) drafts.push(draft);
    });
    // Each parse the steps wait for finishes; the outside change is held until the last.
    await expect
      .poll(() => {
        parser.release();
        return outside.mock.calls.length;
      })
      .toBe(1);
    stopRecording();
    // The undo, then the queued redo: neither lost.
    expect(drafts).toEqual([replaced, original, replaced]);
    expect(t.shown()).toBe(replaced);
    expect(fixture.errors).toEqual([]);
  });

  it.each(["typed", "composing", "disposed"] as const)(
    "lets a held outside change go on when a waiting step is given up (%s)",
    async (ending) => {
      await using fixture = createFixture();
      const parser = heldParser();
      const original = longDocument("Before");
      const replaced = longDocument("After", "Section");
      const t = mount(fixture, original, {
        ledgerParser: parser.parser,
        sourceSteps: [{ start: 0, end: original.length, replacement: replaced }],
      });
      await t.caretAt("# After".length);
      await undoKey();
      expect(parser.waiting).toBe(1);
      const outside = t.outsideChange();
      expect(outside).not.toHaveBeenCalled();
      if (ending === "typed") await userEvent.keyboard("Z");
      else if (ending === "disposed") t.history.dispose();
      else {
        const composing = vi.spyOn(t.controller, "isComposing").mockReturnValue(true);
        parser.release();
        await act(() => Promise.resolve());
        composing.mockRestore();
      }
      expect(parser.aborted).toBe(ending === "composing" ? 0 : 1);
      await expect.poll(() => outside.mock.calls.length).toBe(1);
      expect(t.lease.getSnapshot().canRedo).toBe(false);
      expect(fixture.errors).toEqual([]);
    },
  );

  it("takes no step for a press made before the view shows the newest document", async () => {
    await using fixture = createFixture();
    const t = mount(fixture, "One.\n", { sourceSteps: [{ start: 3, end: 3, replacement: "!" }] });
    const caughtUp = t.waitForDocument();
    t.lease.applyEdit({
      basedOnVersion: t.lease.getSnapshot().editVersion,
      patches: [{ start: 0, end: 0, replacement: "New. " }],
      origin: "source",
      history: "new",
    });
    expect(t.history.undo()).toBe(false);
    t.catchUp();
    caughtUp();
    // Less urgent than a step, it has its turn only once no step waits.
    const outside = t.outsideChange();
    await expect.poll(() => outside.mock.calls.length).toBe(1);
    expect(t.lease.getSnapshot().draftSource).toBe("New. One!.\n");
    expect(t.history.undo()).toBe(true);
    expect(t.shown()).toBe("One!.\n");
    expect(fixture.errors).toEqual([]);
  });

  it("takes nothing after it is disposed while a step waits", async () => {
    await using fixture = createFixture();
    const parser = heldParser();
    const original = longDocument("Before");
    const replaced = longDocument("After", "Section");
    const t = mount(fixture, original, {
      ledgerParser: parser.parser,
      sourceSteps: [{ start: 0, end: original.length, replacement: replaced }],
    });
    const before = t.lease.getSnapshot();
    await t.caretAt(10);
    await undoKey();
    await undoKey();
    expect(parser.waiting).toBe(1);

    t.history.dispose();
    expect(parser.aborted).toBe(1);
    parser.release();
    await act(() => Promise.resolve());
    expect(t.lease.getSnapshot().editVersion).toBe(before.editVersion);
    expect(t.shown()).toBe(replaced);
    expect(fixture.errors).toEqual([]);
  });

  it("hands a queued step Rendered cannot show to Source and keeps none queued after it", async () => {
    await using fixture = createFixture();
    const parser = heldParser();
    const refusing = refusingLedgerParser(REFUSED_MARKER, parser.parser);
    const paragraph = longParagraph();
    const end = paragraph.length;
    const fixed = `${paragraph}u\n`;
    const replaced = longDocument("After", "Section");
    const t = mount(fixture, `${paragraph}\n`, {
      ledgerParser: refusing.parser,
      sourceSteps: [
        // Text Rendered cannot show, then its fix, then a change of the whole document.
        { start: end, end, replacement: REFUSED_MARKER },
        { start: end, end: end + REFUSED_MARKER.length, replacement: "u" },
        { start: 0, end: fixed.length, replacement: replaced },
      ],
    });
    await t.caretAt(10);
    for (let press = 0; press < 3; press += 1) expect(t.history.undo()).toBe(true);
    expect(parser.waiting).toBe(1);

    // The whole-document step is taken; the next one leads to the refused text and goes to
    // Source; the third is not carried over.
    await expect
      .poll(() => {
        parser.release();
        return t.handOff.mock.calls.length;
      })
      .toBe(1);
    const atFixed = t.lease.getSnapshot();
    expect(atFixed.draftSource).toBe(fixed);
    expect(t.handOff).toHaveBeenCalledWith("undo", atFixed.editVersion);
    expect(refusing.refused).toBe(1);
    expect(t.shown()).toBe(fixed);
    // Nothing was left queued: no further step asked for a parse.
    expect(parser.waiting).toBe(0);
    expect(t.lease.getSnapshot().editVersion).toBe(atFixed.editVersion);
    expect(fixture.errors).toEqual([]);
  });

  it("undoes and redoes in an equation's field in Hebrew prose, the writer staying in it", async () => {
    await using fixture = createFixture();
    const source = "שלום $a^2 + b^2 = c^2$ עולם\n";
    const t = mount(fixture, source);
    const inTex = source.indexOf("+ b");
    const inField = inTex - source.indexOf("$") - 1;
    await t.caretAt(inTex);
    const isField = (element: Element | null): element is HTMLTextAreaElement =>
      element instanceof HTMLTextAreaElement &&
      element.classList.contains("scient-markdown-math-source");
    expect(isField(document.activeElement)).toBe(true);

    await userEvent.keyboard("X");
    const typed = source.slice(0, inTex) + "X" + source.slice(inTex);
    expect(t.lease.getSnapshot().draftSource).toBe(typed);

    // The keys go to the field's own handler (mathNodeView `replayHistory`). The paragraph is
    // rebuilt, so a new field takes the focus, with the caret at the change.
    await undoKey();
    expect(t.lease.getSnapshot().draftSource).toBe(source);
    expect(t.shown()).toBe(source);
    const undone = document.activeElement;
    expect(isField(undone) && [undone.value, undone.selectionStart]).toEqual([
      "a^2 + b^2 = c^2",
      inField,
    ]);

    await redoKey();
    expect(t.lease.getSnapshot().draftSource).toBe(typed);
    expect(t.shown()).toBe(typed);
    const redone = document.activeElement;
    expect(isField(redone) && [redone.value, redone.selectionStart]).toEqual([
      "a^2 X+ b^2 = c^2",
      inField + 1,
    ]);

    // The next key goes after X, in the field, not after the closing dollar.
    await userEvent.keyboard("Y");
    expect(t.lease.getSnapshot().draftSource).toBe(
      source.slice(0, inTex) + "XY" + source.slice(inTex),
    );
    expect(t.view.state.selection).not.toBeInstanceOf(TextSelection);
    expect(fixture.errors).toEqual([]);
  });
});

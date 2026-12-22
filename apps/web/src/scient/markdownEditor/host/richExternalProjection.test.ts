import {
  createMarkdownSourceLedger,
  type MarkdownSourceLedger,
} from "@scientfactory/scient-markdown";
import { EnvironmentId } from "@t3tools/contracts";
import { TextSelection } from "prosemirror-state";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  MarkdownLedgerCancelledError,
  MarkdownLedgerRefusedError,
  type MarkdownLedgerParser,
} from "../parsing/markdownLedgerWorker";
import {
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "../persistence/markdownPersistenceRegistry";
import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import { ScientProseMirrorSession, type ScientReadySourceUpdate } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { registerRichExternalProjection } from "./richExternalProjection";

/** Whole-document parses the test finishes by hand, as a worker would. */
function gatedParser() {
  const calls: {
    readonly source: string;
    readonly signal: AbortSignal | undefined;
    readonly resolve: (ledger: MarkdownSourceLedger) => void;
    readonly reject: (error: unknown) => void;
  }[] = [];
  const parser: MarkdownLedgerParser = {
    usesWorker: true,
    dispose: () => {},
    parse: (source, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ source, signal, resolve, reject });
        signal?.addEventListener(
          "abort",
          () => reject(new MarkdownLedgerCancelledError("Markdown parse cancelled.")),
          { once: true },
        );
      }),
  };
  return {
    parser,
    calls,
    finish: (index = calls.length - 1) =>
      calls[index]!.resolve(createMarkdownSourceLedger(calls[index]!.source)),
    refuse: (index = calls.length - 1) =>
      calls[index]!.reject(new MarkdownLedgerRefusedError("Refused by the test.")),
  };
}

const LONG = Array.from(
  { length: 400 },
  (_, index) =>
    `Paragraph ${index} with **bold**, $x_${index}$ and [a link](https://e.com/${index}).\n\n`,
).join("");
/** A new reference definition changes how the whole document parses: a whole parse is needed. */
const WITH_DEFINITION = `Intro.\n\n${LONG}[a]: https://example.com/\n`;
/** Ordinary edits at both ends: also a whole parse, and they merge with an edit in between. */
const BOTH_ENDS = `Intro.\n\n${LONG.replace("Paragraph 399 ", "Paragraph last ")}`;
/** One letter typed into paragraph 5. */
const typedIn = (source: string) => source.replace("Paragraph 5 ", "Paragraph 5 x");

/** The document position just after `text` at the start of a paragraph's text. */
function positionAfter(session: ScientProseMirrorSession, text: string): number {
  let at = -1;
  session.state.doc.descendants((node, position) => {
    if (at < 0 && node.isText && node.text!.startsWith(text)) at = position + text.length;
    return at < 0;
  });
  expect(at).toBeGreaterThan(0);
  return at;
}

/** Lets promise callbacks run, without waiting on the clock. */
async function settle() {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

function setup(initial: string) {
  let disk = { source: initial, revision: "r0" };
  let reads = 0;
  let beforeRead = () => {};
  const registry = new MarkdownPersistenceRegistry({
    checkpointStore: createTestCheckpointStore(),
    createTransport: () => ({
      write: async (intent) => {
        // Compare and swap, as the file system does: a save never replaces a file it has not seen.
        if (intent.expectedRevision !== disk.revision) throw "conflict";
        disk = { source: intent.source, revision: `w${intent.source.length}` };
        return { revision: disk.revision };
      },
      read: async () => {
        reads += 1;
        beforeRead();
        return disk;
      },
      classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
      subscribe: () => () => {},
      project: () => {},
    }),
  });
  const lease: MarkdownPersistenceLease = registry.acquire(
    { environmentId: EnvironmentId.make("rich-external"), cwd: "/w", relativePath: "a.md" },
    {
      relativePath: "a.md",
      contents: initial,
      revision: "r0",
      byteLength: initial.length,
      truncated: false,
    },
  )!;
  const gate = gatedParser();
  const session = new ScientProseMirrorSession({
    source: initial,
    revision: "r0",
    ledgerParser: gate.parser,
  });
  let composing = false;
  const settled = new Set<() => void>();
  const controller = {
    session,
    isComposing: () => composing,
    onCompositionSettled: (listener: () => void) => {
      settled.add(listener);
      return () => settled.delete(listener);
    },
    applyPreparedSourceUpdate: vi.fn(
      (prepared: ScientReadySourceUpdate, _outside?: { readonly patches: unknown }) =>
        prepared.apply(),
    ),
  };
  const view = controller as unknown as ScientMarkdownEditorView;
  // As the host does: metadata follows the document (no reparse when the source already matches).
  const unsubscribe = lease.subscribe(() => session.synchronizePersistence(lease.getSnapshot()));
  return {
    lease,
    session,
    controller: view,
    applies: () => controller.applyPreparedSourceUpdate.mock.calls.length,
    applied: () => controller.applyPreparedSourceUpdate.mock.calls,
    gate,
    disk: () => disk.source,
    /** The writer types a letter into paragraph 5 in Rendered, as the host passes it on. */
    type: () => {
      const draft = session.session.draftSource;
      const at = positionAfter(session, "Paragraph 5 ");
      session.applyTransaction(session.state.tr.insertText("x", at), "user");
      expect(session.session.draftSource).toBe(typedIn(draft));
      lease.change(session.session.draftSource, lease.getSnapshot().editVersion);
    },
    /** The same letter typed in the Source view of the pair: the rich session follows it. */
    typeInSource: () => {
      const typed = typedIn(session.session.draftSource);
      lease.change(typed, lease.getSnapshot().editVersion);
    },
    /** Runs just before each read of the file returns. */
    beforeRead: (action: () => void) => {
      beforeRead = action;
    },
    reads: () => reads,
    setDisk: (source: string) => {
      disk = { source, revision: `d${source.length}` };
    },
    setComposing: (value: boolean) => {
      composing = value;
      if (!value) for (const listener of settled) listener();
    },
    settledListeners: () => settled.size,
    [Symbol.dispose]: () => {
      unsubscribe();
      lease.release();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("outside changes in the Rendered view", () => {
  it("shows a bounded outside change at once, in place", async () => {
    using h = setup("# Title\n\nOne.\n\nTwo.\n");
    const shown: number[] = [];
    const detach = registerRichExternalProjection(h.controller, h.lease, (version) =>
      shown.push(version),
    );
    const before = h.session.state.doc.child(0);
    h.setDisk("# Title\n\nOne.\n\nTwo, changed.\n");
    expect(await h.lease.refresh()).toBe(true);
    expect(h.session.session.draftSource).toBe("# Title\n\nOne.\n\nTwo, changed.\n");
    expect(h.session.state.doc.child(0)).toBe(before);
    // Shown as an outside change: a field the writer is typing in keeps them, mapped through it.
    const start = "# Title\n\nOne.\n\nTwo".length;
    expect(h.applied()[0]![1]).toEqual({
      patches: [{ start, end: start, replacement: ", changed" }],
    });
    expect(shown).toEqual([1]);
    expect(h.lease.getSnapshot()).toMatchObject({ editVersion: 1, pending: false });
    expect(h.gate.calls).toHaveLength(0);
    detach();
  });

  it("parses a document-wide change in the worker while the document waits, then shows it", async () => {
    using h = setup(LONG);
    const shown: number[] = [];
    const detach = registerRichExternalProjection(h.controller, h.lease, (version) =>
      shown.push(version),
    );
    h.setDisk(WITH_DEFINITION);
    const refreshed = h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    // The document waits for the view: neither taken nor saved over.
    expect(h.lease.getSnapshot()).toMatchObject({ draftSource: LONG, pending: true });
    expect(h.gate.calls.map((call) => call.source)).toEqual([WITH_DEFINITION]);
    const readsBefore = h.reads();
    h.gate.finish();
    await vi.waitFor(() => expect(h.lease.getSnapshot().draftSource).toBe(WITH_DEFINITION));
    // The document read the file again and took the prepared result: one parse in all.
    expect(h.reads()).toBe(readsBefore + 1);
    expect(h.gate.calls).toHaveLength(1);
    expect(h.session.session.draftSource).toBe(WITH_DEFINITION);
    expect(shown).toEqual([1]);
    expect(h.lease.getSnapshot()).toMatchObject({ editVersion: 1, pending: false });
    await expect(refreshed).resolves.toBe(true);
    detach();
  });

  it("parses once for two registrations on one editor, and changes the view once", async () => {
    using h = setup(LONG);
    const shown: number[] = [];
    const first = registerRichExternalProjection(h.controller, h.lease, (version) =>
      shown.push(version),
    );
    const second = registerRichExternalProjection(h.controller, h.lease, (version) =>
      shown.push(version),
    );
    h.setDisk(WITH_DEFINITION);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    h.gate.finish();
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(WITH_DEFINITION));
    expect(h.gate.calls).toHaveLength(1);
    // Both are told; the view changes once, and the second does not fail the document's update.
    expect(shown).toEqual([1, 1]);
    expect(h.applies()).toBe(1);
    expect(h.lease.getSnapshot()).toMatchObject({ editVersion: 1, pending: false });
    first();
    second();
  });

  it("starts no parse while the writer's undo or redo waits, and shows the change after", async () => {
    using h = setup(LONG);
    let historyHolds = true;
    const detach = registerRichExternalProjection(
      h.controller,
      h.lease,
      () => {},
      undefined,
      () => historyHolds,
    );
    h.setDisk(WITH_DEFINITION);
    const refreshed = h.lease.refresh();
    await settle();
    // Nothing that would cancel the step's parse: the document waits, as for a composition.
    expect(h.gate.calls).toHaveLength(0);
    expect(h.lease.getSnapshot()).toMatchObject({ draftSource: LONG, pending: true });
    // The steps end: the history asks the document again.
    historyHolds = false;
    h.lease.resumeExternalUpdates();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    h.gate.finish();
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(WITH_DEFINITION));
    await expect(refreshed).resolves.toBe(true);
    detach();
  });

  it("waits for a composition to settle, then shows the change", async () => {
    using h = setup("One.\n\nTwo.\n");
    const detach = registerRichExternalProjection(h.controller, h.lease, () => {});
    h.setComposing(true);
    h.setDisk("One.\n\nTwo!\n");
    const refreshed = h.lease.refresh();
    await settle();
    expect(h.session.session.draftSource).toBe("One.\n\nTwo.\n");
    expect(h.lease.getSnapshot()).toMatchObject({ draftSource: "One.\n\nTwo.\n", pending: true });
    h.setComposing(false);
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe("One.\n\nTwo!\n"));
    await expect(refreshed).resolves.toBe(true);
    detach();
    expect(h.settledListeners()).toBe(0);
  });

  it("keeps the parse the writer outdated, and shows both edits without parsing again", async () => {
    using h = setup(LONG);
    const detach = registerRichExternalProjection(h.controller, h.lease, () => {});
    h.setDisk(BOTH_ENDS);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    // The writer types in the Source view of the pair meanwhile: the parse no longer fits.
    h.typeInSource();
    expect(h.gate.calls[0]!.signal?.aborted).toBe(false);
    const readsBefore = h.reads();
    h.gate.finish();
    await settle();
    // Not at once: an outdated parse asks again after a short delay.
    expect(h.reads()).toBe(readsBefore);
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(typedIn(BOTH_ENDS)));
    // The kept parse, caught up by a window parse: no second whole parse.
    expect(h.gate.calls).toHaveLength(1);
    expect(h.lease.getSnapshot().draftSource).toBe(typedIn(BOTH_ENDS));
    // The merged text is saved over the file it was merged with.
    await vi.waitFor(() => expect(h.disk()).toBe(typedIn(BOTH_ENDS)));
    expect(h.lease.getSnapshot().pending).toBe(false);
    detach();
  });

  it("shows an outside change and saves while the writer keeps typing in Rendered", async () => {
    using h = setup(LONG);
    const detach = registerRichExternalProjection(h.controller, h.lease, () => {});
    h.setDisk(BOTH_ENDS);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    // A letter during the parse, and another before every read of the file from now on.
    h.type();
    let typed = 1;
    h.beforeRead(() => {
      if (typed < 20) {
        h.type();
        typed += 1;
      }
    });
    h.gate.finish();
    await vi.waitFor(() => expect(h.session.session.draftSource).toContain("Paragraph last "));
    expect(h.gate.calls).toHaveLength(1);
    expect(h.session.session.draftSource).toContain(`Paragraph 5 ${"x".repeat(typed)}with`);
    // Saves go on: every letter, with the outside change, reaches the file.
    h.beforeRead(() => {});
    await vi.waitFor(() => expect(h.disk()).toBe(h.lease.getSnapshot().draftSource));
    expect(h.disk()).toBe(BOTH_ENDS.replace("Paragraph 5 ", `Paragraph 5 ${"x".repeat(typed)}`));
    expect(h.lease.getSnapshot().pending).toBe(false);
    detach();
  });

  it("shows only the latest file when it changes again during the parse", async () => {
    using h = setup(LONG);
    const drafts: string[] = [];
    h.lease.subscribe(() => drafts.push(h.lease.getSnapshot().draftSource));
    const shown: string[] = [];
    const detach = registerRichExternalProjection(h.controller, h.lease, () =>
      shown.push(h.session.session.draftSource),
    );
    h.setDisk(BOTH_ENDS);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    // Rewritten again: same length (and so the same test revision), other text.
    const latest = BOTH_ENDS.replace("Paragraph last ", "Paragraph LAST ");
    expect(latest.length).toBe(BOTH_ENDS.length);
    h.setDisk(latest);
    h.gate.finish();
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(latest));
    expect(h.lease.getSnapshot().draftSource).toBe(latest);
    expect(drafts).not.toContain(BOTH_ENDS);
    // What the view showed when the document took it: the latest file, never the parsed one.
    expect(shown).toEqual([latest]);
    expect(h.applies()).toBe(1);
    expect(h.gate.calls).toHaveLength(1);
    detach();
  });

  it("goes on through the registration still attached when the other one leaves", async () => {
    using h = setup(LONG);
    const first = registerRichExternalProjection(h.controller, h.lease, () => {});
    const second = registerRichExternalProjection(h.controller, h.lease, () => {});
    h.setDisk(BOTH_ENDS);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    const readsBefore = h.reads();
    first();
    // Leaving resumes the document, which waits on the shared parse again.
    await vi.waitFor(() => expect(h.reads()).toBe(readsBefore + 1));
    expect(h.gate.calls[0]!.signal?.aborted).toBe(false);
    h.type();
    h.gate.finish();
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(typedIn(BOTH_ENDS)));
    await vi.waitFor(() => expect(h.disk()).toBe(typedIn(BOTH_ENDS)));
    second();
  });

  it("does not parse again when only the selection moves during the parse", async () => {
    using h = setup(LONG);
    const detach = registerRichExternalProjection(h.controller, h.lease, () => {});
    h.setDisk(BOTH_ENDS);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    const at = positionAfter(h.session, "Paragraph 100 ");
    const doc = h.session.state.doc;
    h.session.applyTransaction(
      h.session.state.tr.setSelection(TextSelection.create(doc, at)),
      "user",
    );
    h.gate.finish();
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(BOTH_ENDS));
    expect(h.gate.calls).toHaveLength(1);
    // The selection stays where the writer put it.
    expect(h.session.state.selection.$head.parent.textContent.slice(0, 13)).toBe("Paragraph 100");
    detach();
  });

  it("keeps the file's text when the writer's edit cannot merge with it", async () => {
    using h = setup(LONG);
    const detach = registerRichExternalProjection(h.controller, h.lease, () => {});
    h.setDisk(WITH_DEFINITION);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    h.type();
    h.gate.finish(0);
    // A new definition can change what the typed text means, so the two are not merged: the
    // document's usual choice keeps the writer's text and holds the file's for recovery.
    await vi.waitFor(() => expect(h.disk()).toBe(typedIn(LONG)));
    expect(h.lease.getSnapshot()).toMatchObject({
      draftSource: typedIn(LONG),
      recoverySource: WITH_DEFINITION,
      recoveryFromElsewhere: true,
    });
    expect(h.session.session.draftSource).toBe(typedIn(LONG));
    detach();
  });

  it("tries a parse other work keeps cancelling again, waiting longer each time, until it shows the change", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    using h = setup(LONG);
    const shown: number[] = [];
    const detach = registerRichExternalProjection(h.controller, h.lease, (version) =>
      shown.push(version),
    );
    h.setDisk(BOTH_ENDS);
    void h.lease.refresh();
    await settle();
    const ours = () => h.gate.calls.filter((call) => call.source === BOTH_ENDS).length;
    expect(ours()).toBe(1);
    // More cancellations in a row than the view once took before giving up.
    for (let round = 1; round <= 4; round += 1) {
      // Another caller's whole parse replaces this view's, with the editor unchanged.
      const other = h.session.prepareSourceUpdate({
        previousSource: LONG,
        source: `Other.\n\n${LONG}Other.\n`,
        patches: [
          { start: 0, end: 0, replacement: "Other.\n\n" },
          { start: LONG.length, end: LONG.length, replacement: "Other.\n" },
        ],
        editVersion: 1,
      } as never);
      expect(other.kind).toBe("pending");
      await settle();
      // The document waits for the view: a cancelled parse is never taken as a refusal.
      expect(h.lease.getSnapshot()).toMatchObject({ draftSource: LONG, pending: true });
      // Asked again only once its wait, twice the last one, is over: no busy loop.
      await vi.advanceTimersByTimeAsync(100 * 2 ** (round - 1) - 1);
      await settle();
      expect(ours()).toBe(round);
      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(ours()).toBe(round + 1);
    }
    vi.useRealTimers();
    h.gate.finish(h.gate.calls.findLastIndex((call) => call.source === BOTH_ENDS));
    await vi.waitFor(() => expect(h.lease.getSnapshot().draftSource).toBe(BOTH_ENDS));
    // Shown by the view, as prepared in the worker.
    expect(h.session.session.draftSource).toBe(BOTH_ENDS);
    expect(h.applies()).toBe(1);
    expect(shown).toEqual([1]);
    expect(ours()).toBe(5);
    expect(h.lease.getSnapshot()).toMatchObject({ pending: false, conflict: null });
    detach();
  });

  it("hands a text the parser refuses to Source while the document waits, once", async () => {
    using h = setup(LONG);
    const refused: unknown[] = [];
    const detach = registerRichExternalProjection(
      h.controller,
      h.lease,
      () => {},
      (error) => refused.push(error),
    );
    h.setDisk(WITH_DEFINITION);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    h.gate.refuse();
    await vi.waitFor(() => expect(refused).toHaveLength(1));
    expect(refused[0]).toBeInstanceOf(MarkdownLedgerRefusedError);
    // Neither taken nor kept as a conflict: the document waits for Source to take over.
    await settle();
    expect(h.lease.getSnapshot()).toMatchObject({
      draftSource: LONG,
      pending: true,
      conflict: null,
    });
    expect(h.gate.calls).toHaveLength(1);
    expect(refused).toHaveLength(1);
    // The view is taken down: the document goes on, here without a rich view.
    detach();
    await vi.waitFor(() => expect(h.lease.getSnapshot().draftSource).toBe(WITH_DEFINITION));
    expect(h.lease.getSnapshot()).toMatchObject({ pending: false, conflict: null });
  });

  it("leaves a text the parser refuses to the document's usual handling, without looping", async () => {
    using h = setup(LONG);
    const detach = registerRichExternalProjection(h.controller, h.lease, () => {});
    h.setDisk(WITH_DEFINITION);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    h.gate.refuse();
    // The clean document takes the file; the view follows by its existing synchronization.
    await vi.waitFor(() => expect(h.lease.getSnapshot().draftSource).toBe(WITH_DEFINITION));
    expect(h.gate.calls).toHaveLength(1);
    expect(h.lease.getSnapshot().pending).toBe(false);
    detach();
  });

  it("stops the parse and lets the document go on when it is detached", async () => {
    using h = setup(LONG);
    const detach = registerRichExternalProjection(h.controller, h.lease, () => {});
    h.setDisk(WITH_DEFINITION);
    void h.lease.refresh();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(1));
    expect(h.lease.getSnapshot().pending).toBe(true);
    detach();
    expect(h.gate.calls[0]!.signal?.aborted).toBe(true);
    // Unregistering resumes the document; with no rich view it takes the file directly.
    await vi.waitFor(() => expect(h.lease.getSnapshot().draftSource).toBe(WITH_DEFINITION));
    expect(h.lease.getSnapshot().pending).toBe(false);
    expect(h.gate.calls).toHaveLength(1);
    expect(h.settledListeners()).toBe(0);
  });
});

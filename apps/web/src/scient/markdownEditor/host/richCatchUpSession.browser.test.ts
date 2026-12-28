import {
  createMarkdownSourceLedger,
  type MarkdownSourceLedger,
} from "@scientfactory/scient-markdown";
import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../../../test/render";
import {
  MarkdownLedgerCancelledError,
  MarkdownLedgerRefusedError,
  type MarkdownLedgerParser,
} from "../parsing/markdownLedgerWorker";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import { ScientProseMirrorSession, type ScientReadySourceUpdate } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { createRenderedUpdates } from "./renderedUpdates";
import { createRichCatchUp } from "./richCatchUp";

/** Whole-document parses the test finishes by hand, as a worker would. */
function gatedParser() {
  const calls: {
    readonly source: string;
    readonly resolve: (ledger: MarkdownSourceLedger) => void;
    readonly reject: (error: unknown) => void;
  }[] = [];
  const parser: MarkdownLedgerParser = {
    usesWorker: true,
    dispose: () => {},
    parse: (source, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ source, resolve, reject });
        signal?.addEventListener("abort", () => reject(new MarkdownLedgerCancelledError()), {
          once: true,
        });
      }),
  };
  return {
    parser,
    calls,
    finish: () => calls.at(-1)!.resolve(createMarkdownSourceLedger(calls.at(-1)!.source)),
    refuse: () => calls.at(-1)!.reject(new MarkdownLedgerRefusedError("Refused by the test.")),
  };
}

const LONG = Array.from(
  { length: 400 },
  (_, index) => `Paragraph ${index} with **bold** and $x_${index}$.\n\n`,
).join("");
/** Changes at both ends: a whole parse, in the worker. */
const BOTH_ENDS = `Intro.\n\n${LONG.replace("Paragraph 399 ", "Paragraph last ")}`;

/** Lets promise callbacks run, without waiting on the clock. */
async function settle() {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

function setup() {
  const gate = gatedParser();
  const session = new ScientProseMirrorSession({
    source: LONG,
    revision: "r0",
    ledgerParser: gate.parser,
  });
  let composing = false;
  let active = true;
  const settledListeners = new Set<() => void>();
  const controller = {
    session,
    isComposing: () => composing,
    get isActive() {
      return active;
    },
    onCompositionSettled: (listener: () => void) => {
      settledListeners.add(listener);
      return () => settledListeners.delete(listener);
    },
    applyPreparedSourceUpdate: vi.fn((prepared: ScientReadySourceUpdate) => prepared.apply()),
    synchronizePersistence: vi.fn((snapshot: ScientProseMirrorSession["session"]) => {
      session.synchronizePersistence(snapshot);
    }),
  };
  let snapshot = { ...session.session, editVersion: 0 };
  const lease = {
    getSnapshot: () => snapshot,
    // This document moves by setting its text, so no exact change is on record.
    getChangesSince: () => null,
  } as unknown as MarkdownPersistenceLease;
  let shownVersion = 0;
  const behind: boolean[] = [];
  const handedOff: unknown[] = [];
  const view = controller as unknown as ScientMarkdownEditorView;
  const updates = createRenderedUpdates(view);
  const catchUp = createRichCatchUp({
    controller: view,
    updates,
    persistence: () => lease,
    shownVersion: () => shownVersion,
    onShown: (version) => {
      shownVersion = version;
    },
    isActive: () => active,
    handOff: (error) => handedOff.push(error),
    onBehindChange: (next) => behind.push(next),
  });
  return {
    [Symbol.dispose]: () => updates.dispose(),
    session,
    gate,
    controller,
    catchUp,
    behind,
    handedOff,
    shownVersion: () => shownVersion,
    /** The document takes `source` without this view (a restore, a conflict choice). */
    document: (source: string) => {
      snapshot = { ...snapshot, draftSource: source, editVersion: snapshot.editVersion + 1 };
    },
    setComposing: (value: boolean) => {
      composing = value;
      if (!value) for (const listener of settledListeners) listener();
    },
    deactivate: () => {
      active = false;
    },
  };
}

describe("a shown paired Rendered view catching up with its document", () => {
  it("parses a document-wide change in the worker, read-only meanwhile", async () => {
    using h = setup();
    h.document(BOTH_ENDS);
    h.catchUp.synchronize();
    expect(h.gate.calls.map((call) => call.source)).toEqual([BOTH_ENDS]);
    expect(h.catchUp.isBehind()).toBe(true);
    expect(h.behind).toEqual([true]);
    expect(h.session.session.draftSource).toBe(LONG);
    // Asked again for the same version: the parse in progress goes on.
    h.catchUp.synchronize();
    expect(h.gate.calls).toHaveLength(1);
    h.gate.finish();
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(BOTH_ENDS));
    expect(h.behind).toEqual([true, false]);
    expect(h.shownVersion()).toBe(1);
    expect(h.handedOff).toEqual([]);
  });

  it("waits for a composition to settle, staying editable", () => {
    using h = setup();
    h.setComposing(true);
    h.document(BOTH_ENDS);
    h.catchUp.synchronize();
    expect(h.gate.calls).toHaveLength(0);
    expect(h.behind).toEqual([]);
    h.setComposing(false);
    expect(h.gate.calls).toHaveLength(1);
    expect(h.behind).toEqual([true]);
  });

  it("shows nothing under a composition begun during its parse, then the same parse", async () => {
    using h = setup();
    h.document(BOTH_ENDS);
    h.catchUp.synchronize();
    h.setComposing(true);
    h.gate.finish();
    await settle();
    expect(h.session.session.draftSource).toBe(LONG);
    h.setComposing(false);
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(BOTH_ENDS));
    expect(h.gate.calls).toHaveLength(1);
    expect(h.behind).toEqual([true, false]);
  });

  it("prepares a view without input whatever its input method left unfinished", async () => {
    using h = setup();
    h.deactivate();
    h.setComposing(true);
    h.document(BOTH_ENDS);
    const prepared = h.catchUp.prepare(new AbortController().signal);
    expect(h.gate.calls).toHaveLength(1);
    h.gate.finish();
    await expect(prepared).resolves.toBe(true);
  });

  it("hands a text the parser refuses to Source", async () => {
    using h = setup();
    h.document(BOTH_ENDS);
    h.catchUp.synchronize();
    h.gate.refuse();
    await vi.waitFor(() => expect(h.handedOff).toHaveLength(1));
    expect(h.handedOff[0]).toBeInstanceOf(MarkdownLedgerRefusedError);
    expect(h.session.session.draftSource).toBe(LONG);
  });

  it("shows the newest text when an older one is refused", async () => {
    using h = setup();
    h.document(`Older.${BOTH_ENDS}`);
    h.catchUp.synchronize();
    h.document(BOTH_ENDS);
    h.gate.refuse();
    await vi.waitFor(() => expect(h.gate.calls).toHaveLength(2));
    h.gate.finish();
    await vi.waitFor(() => expect(h.session.session.draftSource).toBe(BOTH_ENDS));
    expect(h.handedOff).toEqual([]);
    expect(h.behind).toEqual([true, false]);
  });

  it.each(["applyPreparedSourceUpdate", "synchronizePersistence"] as const)(
    "tells the view switch when %s throws, and prepares the view when asked again",
    async (member) => {
      using h = setup();
      using _log = vi.spyOn(console, "error").mockImplementation(() => {});
      const thrown = new Error("Thrown by the test.");
      h.deactivate();
      h.document(BOTH_ENDS);
      h.controller[member].mockImplementationOnce(() => {
        throw thrown;
      });
      const { signal } = new AbortController();
      const failed = h.catchUp.prepare(signal);
      h.gate.finish();
      await expect(failed).rejects.toBe(thrown);
      const again = h.catchUp.prepare(signal);
      await expect(Promise.resolve(again)).resolves.toBe(true);
      expect(h.session.session.draftSource).toBe(BOTH_ENDS);
      expect(h.gate.calls).toHaveLength(1);
    },
  );

  it("prepares a view without input for the text the writer settles on, once they pause", async () => {
    using _clock = fakeTimers();
    using h = setup();
    h.deactivate();
    const typed = (count: number) =>
      BOTH_ENDS.replace("Intro.", `${"[a]: /x\n".repeat(count)}Intro.`);
    h.document(typed(1));
    const prepared = h.catchUp.prepare(new AbortController().signal);
    // Typing goes on in Source, faster than the wait, while and after the first text is parsed.
    for (let count = 2; count <= 20; count += 1) {
      h.document(typed(count));
      if (count === 3) h.gate.finish();
      await settle();
      await vi.advanceTimersByTimeAsync(90);
    }
    // The text it had when it was asked, and nothing since: it never chases the keys.
    expect(h.gate.calls.map((call) => call.source)).toEqual([typed(1)]);
    // The writer pauses: the newest text is prepared with no further input.
    using parses = vi.spyOn(h.session, "prepareSourceUpdate");
    await vi.advanceTimersByTimeAsync(200);
    expect(parses).toHaveBeenCalledOnce();
    if (h.gate.calls.length > 1) h.gate.finish();
    await expect(prepared).resolves.toBe(true);
    expect(h.session.session.draftSource).toBe(typed(20));
    expect(h.behind).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("goes again after each outdated parse, then gives the document to Source", async () => {
    using _clock = fakeTimers();
    using h = setup();
    // The view changed before each prepared text could be shown.
    h.controller.applyPreparedSourceUpdate.mockReturnValue(false);
    h.document(BOTH_ENDS);
    using prepares = vi.spyOn(h.session, "prepareSourceUpdate");
    h.catchUp.synchronize();
    h.gate.finish();
    await settle();
    for (let round = 1; round <= 8; round += 1) {
      expect(prepares).toHaveBeenCalledTimes(round);
      // Not a refusal, and not asked again before its wait is over.
      expect(h.handedOff).toEqual([]);
      await vi.advanceTimersByTimeAsync(99);
      expect(prepares).toHaveBeenCalledTimes(round);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(h.handedOff).toHaveLength(1);
    expect(h.handedOff[0]).not.toBeInstanceOf(MarkdownLedgerRefusedError);
    // Nothing more runs after it gave up.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(prepares).toHaveBeenCalledTimes(9);
    expect(h.gate.calls).toHaveLength(1);
    expect(h.session.session.draftSource).toBe(LONG);
  });

  it("fails when showing the text is what keeps moving it, instead of preparing forever", async () => {
    using _clock = fakeTimers();
    using h = setup();
    h.deactivate();
    let moves = 0;
    h.controller.applyPreparedSourceUpdate.mockImplementation((ready) => {
      const applied = ready.apply();
      moves += 1;
      h.document(`${h.session.session.draftSource}!`);
      return applied;
    });
    h.document(`${LONG}Ends.\n`);
    const prepared = h.catchUp.prepare(new AbortController().signal);
    const failed = expect(prepared).rejects.toThrow("falling behind");
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;
    expect(moves).toBe(9);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops when the view goes dormant, and is editable again", async () => {
    using h = setup();
    h.document(BOTH_ENDS);
    h.catchUp.synchronize();
    h.deactivate();
    h.catchUp.stop();
    expect(h.behind).toEqual([true, false]);
    await settle();
    h.gate.calls[0]!.resolve(createMarkdownSourceLedger(BOTH_ENDS));
    await settle();
    expect(h.session.session.draftSource).toBe(LONG);
    expect(h.controller.applyPreparedSourceUpdate).not.toHaveBeenCalled();
  });
});

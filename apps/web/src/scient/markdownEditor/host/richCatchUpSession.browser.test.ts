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
  const settledListeners = new Set<() => void>();
  const controller = {
    session,
    isComposing: () => composing,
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
  const resumeExternalUpdates = vi.fn();
  const lease = {
    getSnapshot: () => snapshot,
    resumeExternalUpdates,
  } as unknown as MarkdownPersistenceLease;
  let shownVersion = 0;
  const behind: boolean[] = [];
  const handedOff: unknown[] = [];
  let active = true;
  const catchUp = createRichCatchUp({
    controller: controller as unknown as ScientMarkdownEditorView,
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
    [Symbol.dispose]: () => catchUp.dispose(),
    session,
    gate,
    controller,
    catchUp,
    behind,
    handedOff,
    resumeExternalUpdates,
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
    /** Another preparation on the rich editor, which cancels one in progress. */
    prepareOther: () =>
      session.prepareSourceUpdate({
        previousSource: session.session.draftSource,
        source: `Other.\n\n${LONG}Other.\n`,
        patches: [
          { start: 0, end: 0, replacement: "Other.\n\n" },
          { start: LONG.length, end: LONG.length, replacement: "Other.\n" },
        ],
        editVersion: 99,
      }),
  };
}

describe("a shown paired Rendered view catching up with its document", () => {
  it("takes only the metadata when it already shows the text", () => {
    using h = setup();
    h.document(LONG);
    h.catchUp.synchronize();
    expect(h.controller.applyPreparedSourceUpdate).not.toHaveBeenCalled();
    expect(h.controller.synchronizePersistence).toHaveBeenCalledTimes(1);
    expect(h.shownVersion()).toBe(1);
    expect(h.behind).toEqual([]);
    expect(h.gate.calls).toHaveLength(0);
  });

  it("shows a bounded change at once, editable throughout", () => {
    using h = setup();
    const typed = LONG.replace("Paragraph 5 ", "Paragraph 5 x");
    h.document(typed);
    h.catchUp.synchronize();
    expect(h.session.session.draftSource).toBe(typed);
    expect(h.shownVersion()).toBe(1);
    expect(h.behind).toEqual([]);
    expect(h.gate.calls).toHaveLength(0);
  });

  it("parses a document-wide change in the worker, read-only meanwhile, then lets outside changes go on", async () => {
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
    expect(h.resumeExternalUpdates).toHaveBeenCalledTimes(1);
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

  it("hands a text the parser refuses to Source", async () => {
    using h = setup();
    h.document(BOTH_ENDS);
    h.catchUp.synchronize();
    h.gate.refuse();
    await vi.waitFor(() => expect(h.handedOff).toHaveLength(1));
    expect(h.handedOff[0]).toBeInstanceOf(MarkdownLedgerRefusedError);
    expect(h.session.session.draftSource).toBe(LONG);
  });

  it("tries a cancelled parse again, waiting longer each time, then gives the document to Source", async () => {
    using _clock = fakeTimers();
    using h = setup();
    h.document(BOTH_ENDS);
    h.catchUp.synchronize();
    const ours = () => h.gate.calls.filter((call) => call.source === BOTH_ENDS).length;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      expect(ours()).toBe(attempt);
      expect(h.prepareOther().kind).toBe("pending");
      await settle();
      // Not a refusal, and not asked again before its wait is over.
      expect(h.handedOff).toEqual([]);
      await vi.advanceTimersByTimeAsync(100 * 2 ** (attempt - 1) - 1);
      expect(ours()).toBe(attempt);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(ours()).toBe(7);
    expect(h.prepareOther().kind).toBe("pending");
    await settle();
    expect(h.handedOff).toHaveLength(1);
    expect(h.handedOff[0]).not.toBeInstanceOf(MarkdownLedgerRefusedError);
    // Nothing more runs after it gave up.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ours()).toBe(7);
    expect(h.session.session.draftSource).toBe(LONG);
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

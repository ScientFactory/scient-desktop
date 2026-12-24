import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";

import { MarkdownLedgerRefusedError } from "../parsing/markdownLedgerWorker";
import type { ScientReadySourceUpdate, ScientSourceUpdateOutcome } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";

/**
 * What can bring a Rendered view up to date, most urgent first. Each is based on the one before
 * being done: a step is planned on the accepted document, which the view must show; an outside
 * change is merged into what the steps leave.
 */
const ORDER = ["document", "step", "outside"] as const;
type RenderedUpdateKind = (typeof ORDER)[number];

/** Between an outdated or waiting round and the next one. */
const RETRY_MS = 100;
/** Outdated rounds in a row before the work is given up. */
const MAX_OUTDATED_ROUNDS = 8;

export interface RenderedUpdateWork {
  /**
   * The change to prepare now, read again for every round. `"wait"`: not yet (a composition, a
   * document still changing). Null: nothing is left to do.
   */
  round(): MarkdownExternalUpdate | "wait" | null;
  /** The round needs a parse in the worker, so the change is shown later. */
  pending?(): void;
  /**
   * Shows a prepared change. `"next"`: shown, and more is left, in a task of its own.
   * `"again"`: it no longer fits, or left the view behind.
   */
  show(ready: ScientReadySourceUpdate, change: MarkdownExternalUpdate): "done" | "next" | "again";
  /** Over, unless stopped: with an error when the text is refused or rounds stay outdated. */
  ended(error: Error | null): void;
}

export interface RenderedUpdates {
  /** Starts this kind of work, at once when nothing more urgent runs. Work under way goes on. */
  run(kind: RenderedUpdateKind, work: RenderedUpdateWork): void;
  /** Drops this kind of work without `ended`. */
  stop(kind: RenderedUpdateKind): void;
  has(kind: RenderedUpdateKind): boolean;
  dispose(): void;
}

/**
 * The one owner of a Rendered editor's updates: one round at a time, most urgent work first.
 * A round that needs the worker replaces a less urgent one there, which gets another turn after
 * it.
 */
export function createRenderedUpdates(controller: ScientMarkdownEditorView): RenderedUpdates {
  interface Entry {
    readonly kind: RenderedUpdateKind;
    readonly work: RenderedUpdateWork;
    outdated: number;
  }
  const entries = new Map<RenderedUpdateKind, Entry>();
  let running: { readonly entry: Entry; readonly cancel: () => void } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const first = (): Entry | undefined => {
    const kind = ORDER.find((candidate) => entries.has(candidate));
    return kind && entries.get(kind);
  };
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const later = (delay: number) => {
    clearTimer();
    timer = setTimeout(go, delay);
  };
  const cancelRound = () => {
    const round = running;
    running = null;
    round?.cancel();
  };
  const end = (entry: Entry, error: Error | null) => {
    entries.delete(entry.kind);
    entry.work.ended(error);
    // Unless it started new work that already waits.
    if (timer === null) go();
  };

  const settle = (
    entry: Entry,
    change: MarkdownExternalUpdate,
    outcome: ScientSourceUpdateOutcome,
  ) => {
    if (outcome.kind === "failed")
      return end(entry, new MarkdownLedgerRefusedError(outcome.reason));
    const shown = outcome.kind === "ready" ? entry.work.show(outcome, change) : "again";
    // Showing it stopped this work.
    if (entries.get(entry.kind) !== entry) return;
    if (shown === "done") return end(entry, null);
    entry.outdated = shown === "again" ? entry.outdated + 1 : 0;
    if (entry.outdated > MAX_OUTDATED_ROUNDS)
      return end(entry, new Error("The Rendered view kept falling behind the text."));
    later(shown === "again" ? RETRY_MS : 0);
  };

  /**
   * Runs the most urgent work's next round, unless that is what runs. A round of less urgent work
   * goes on until this one needs the worker.
   */
  function go(): void {
    clearTimer();
    const entry = first();
    if (entry === undefined || running?.entry === entry) return;
    const change = entry.work.round();
    if (change === null) return end(entry, null);
    if (change === "wait") return later(RETRY_MS);
    const prepared = controller.session.prepareSourceUpdate(change);
    if (prepared.kind !== "pending") return settle(entry, change, prepared);
    // The session has cancelled the round this replaces.
    const round = { entry, cancel: prepared.cancel };
    running = round;
    entry.work.pending?.();
    void prepared.ready.then((outcome) => {
      if (running !== round) return;
      running = null;
      settle(entry, change, outcome);
    });
  }

  // Work that waited for a composition goes on as it settles. One that ends without this notice
  // (its field was removed) is seen by the next wait.
  const unsubscribe = controller.onCompositionSettled(() => {
    if (timer !== null) go();
  });

  return {
    run: (kind, work) => {
      if (disposed || entries.has(kind)) return;
      const entry = { kind, work, outdated: 0 };
      entries.set(kind, entry);
      if (first() === entry) go();
    },
    stop: (kind) => {
      const entry = entries.get(kind);
      if (entry === undefined) return;
      entries.delete(kind);
      if (running?.entry === entry) cancelRound();
      clearTimer();
      // In a task of its own: the document may be telling of a change right now.
      if (entries.size > 0) later(0);
    },
    has: (kind) => entries.has(kind),
    dispose: () => {
      disposed = true;
      entries.clear();
      cancelRound();
      clearTimer();
      unsubscribe();
    },
  };
}

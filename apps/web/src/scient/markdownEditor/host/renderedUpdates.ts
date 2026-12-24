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
   * The change to prepare now, read again for every round. `"wait"`: not yet (a document still
   * changing). Null: nothing is left to do.
   */
  round(): MarkdownExternalUpdate | "wait" | null;
  /** The round needs a parse in the worker, so the change is shown later. */
  pending?(): void;
  /**
   * Shows a prepared change. `"next"`: shown, and more is left, in a task of its own.
   * `"again"`: it no longer fits, or left the view behind.
   */
  show(ready: ScientReadySourceUpdate, change: MarkdownExternalUpdate): "done" | "next" | "again";
  /** Over, unless stopped: with an error when it threw, or the text is refused or stays outdated. */
  ended(error: Error | null): void;
  /** Given up, not kept waiting, when its turn comes while the writer is composing. */
  readonly endsWhileComposing?: true;
}

export interface RenderedUpdates {
  /** Starts this kind of work, at once when nothing more urgent runs. Work under way goes on. */
  run(kind: RenderedUpdateKind, work: RenderedUpdateWork): void;
  /** Drops this kind of work without `ended`. */
  stop(kind: RenderedUpdateKind): void;
  has(kind: RenderedUpdateKind): boolean;
  /**
   * Whether this kind may change the editor right now: nothing more urgent waits or runs, and the
   * writer is not composing. Work the owner shows has been checked; ask before showing any other.
   */
  mayShow(kind: RenderedUpdateKind): boolean;
  dispose(): void;
}

/**
 * The one owner of a Rendered editor's updates: one round at a time, most urgent work first.
 * Whether work may go on is asked before its round and again when its result is shown: a parse
 * leaves the writer time to compose or undo. Waiting work always has a next turn: from its own
 * round, a timer, or the end of the more urgent work it waits for.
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
  /** A view without input has none to interrupt, whatever an input method left unfinished. */
  const composing = () => controller.isActive && controller.isComposing();
  const mayShow = (kind: RenderedUpdateKind) =>
    !composing() && !ORDER.slice(0, ORDER.indexOf(kind)).some((urgent) => entries.has(urgent));

  const end = (entry: Entry, error: Error | null) => {
    entries.delete(entry.kind);
    if (running?.entry === entry) cancelRound();
    try {
      entry.work.ended(error);
    } finally {
      // Unless it started new work that already waits.
      if (timer === null) go();
    }
  };

  /** Runs a part of the entry's round; a throw ends its work, so nothing waits for it for ever. */
  const attempt = (entry: Entry, part: () => void) => {
    try {
      part();
    } catch (error) {
      console.error("Scient Markdown could not update the Rendered view:", error);
      if (entries.get(entry.kind) !== entry) return;
      end(entry, error instanceof Error ? error : new Error(String(error)));
    }
  };

  const settle = (
    entry: Entry,
    change: MarkdownExternalUpdate,
    outcome: ScientSourceUpdateOutcome,
  ) => {
    if (!mayShow(entry.kind)) {
      // Dropped, and prepared again at its turn; the session keeps the parse.
      if (timer === null) go();
      return;
    }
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

  /** The entry's next round. One of less urgent work goes on until this one needs the worker. */
  const startRound = (entry: Entry) => {
    const change = entry.work.round();
    if (change === null) return end(entry, null);
    if (change === "wait") return later(RETRY_MS);
    const prepared = controller.session.prepareSourceUpdate(change);
    if (prepared.kind !== "pending") return settle(entry, change, prepared);
    // The session has cancelled the round this replaces.
    const round = { entry, cancel: prepared.cancel };
    running = round;
    void prepared.ready.then((outcome) => {
      if (running !== round) return;
      running = null;
      attempt(entry, () => settle(entry, change, outcome));
    });
    entry.work.pending?.();
  };

  /** Gives the most urgent work its turn, unless that is what runs. */
  function go(): void {
    clearTimer();
    const entry = first();
    if (entry === undefined || running?.entry === entry) return;
    if (!composing()) return attempt(entry, () => startRound(entry));
    if (entry.work.endsWhileComposing) return end(entry, null);
    // A composition can end without its notice (its field was removed), so this looks again.
    later(RETRY_MS);
  }

  // Work that waited for a composition goes on as it settles.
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
    mayShow,
    dispose: () => {
      disposed = true;
      entries.clear();
      cancelRound();
      clearTimer();
      unsubscribe();
    },
  };
}

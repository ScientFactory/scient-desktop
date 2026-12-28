import {
  applyExactSourcePatches,
  type DocumentChangeOptions,
  type DocumentHistoryPlan,
  type DocumentSelection,
  type DocumentSourceChange,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientMarkdownExternalHistory } from "../prosemirror/plugins";
import {
  minimalSourcePatch,
  scientMarkdownTransactionOriginKey,
  type ScientSourceUpdateOutcome,
  type ScientUserSourceChange,
} from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { sourceEditHistoryOptions } from "./sourceLineEndings";

/**
 * Rendered reports the changed top-level blocks whole. Each is narrowed to the text that changed,
 * so the document's history keeps small steps and places the caret where the writer edited.
 */
export function narrowRenderedPatches(
  basedOnSource: string,
  patches: ReadonlyArray<DocumentSourcePatch>,
): DocumentSourcePatch[] {
  const narrowed: DocumentSourcePatch[] = [];
  for (const patch of patches) {
    const removed = basedOnSource.slice(patch.start, patch.end);
    if (removed === patch.replacement) continue;
    const inner = minimalSourcePatch(removed, patch.replacement);
    narrowed.push({
      start: patch.start + inner.start,
      end: patch.start + inner.end,
      replacement: inner.replacement,
    });
  }
  return narrowed;
}

/**
 * How one Rendered edit enters the document's one history: typing joins nearby typing, a command
 * or an accepted field edit is a step of its own, and a transaction that asked to stay out of
 * history is no step at all.
 */
export function renderedEditHistoryOptions(
  change: Pick<ScientUserSourceChange, "historyIntent" | "addToHistory">,
  patches: ReadonlyArray<DocumentSourcePatch>,
): DocumentChangeOptions {
  const selections = sourceEditHistoryOptions(patches, "rendered");
  if (!change.addToHistory) return { ...selections, history: "skip" };
  const group = change.historyIntent?.group ?? "typing";
  return { ...selections, history: group === "typing" ? "auto" : "new" };
}

export type RenderedHistoryDirection = "undo" | "redo";

interface RenderedViewHistoryBindings {
  readonly controller: () => ScientMarkdownEditorView | null;
  readonly persistence: () => MarkdownPersistenceLease;
  /** The paired switch gives this view input. */
  readonly isActive: () => boolean;
  /** Records the accepted version the view shows after a step. */
  readonly onShown: (version: number) => void;
  /**
   * Rendered cannot show the text the step leads to (the parser refuses it): Source takes input
   * at the caret Rendered has, the text both show being the same, and takes the step there if
   * the document is still at `basedOnVersion`.
   */
  readonly handOff: (direction: RenderedHistoryDirection, basedOnVersion: number) => void;
}

interface RenderedViewHistory extends ScientMarkdownExternalHistory {
  /**
   * Whether an outside change waits for the writer's steps: true while a step waits for its parse
   * or presses are queued. The document is asked again once they end.
   */
  readonly holdsOutsideChange: () => boolean;
  /** Gives up waiting and queued steps; the document is left as it is. */
  dispose(): void;
}

/**
 * Presses kept while a step waits for its parse: about 3 s of a held key, half the history's
 * steps. Later ones are not taken. Queued steps run one per task, so input and painting go
 * between them.
 */
const MAX_QUEUED_STEPS = 100;
/** An outside change outdates a waiting plan; it is planned again this many times at most. */
const MAX_REPLANS = 1;

/**
 * Rendered's undo and redo in the document's one history (shared with Source). A step is planned,
 * prepared in Rendered and taken only once Rendered shows it; refused text goes to Source
 * (`handOff`). An edit, undo or redo made elsewhere while steps wait or are queued gives them up;
 * an outside change waits for them (`holdsOutsideChange`).
 */
export function renderedViewHistory(bindings: RenderedViewHistoryBindings): RenderedViewHistory {
  /** Presses not yet planned, in order. */
  let queue: RenderedHistoryDirection[] = [];
  /** The parse a planned step waits for. */
  let waiting: { readonly cancel: () => void } | null = null;
  let drain: ReturnType<typeof setTimeout> | null = null;
  let stopListening: (() => void) | null = null;
  /** The document is taking a step of ours. */
  let taking = false;
  /** An outside change was held for the steps: the document is asked again once they end. */
  let outsideChangeHeld = false;

  /** Gives up everything waiting or queued; what was taken stays. */
  const stop = () => {
    queue = [];
    const parse = waiting;
    waiting = null;
    parse?.cancel();
    if (drain !== null) clearTimeout(drain);
    drain = null;
    stopListening?.();
    stopListening = null;
    if (outsideChangeHeld) {
      outsideChangeHeld = false;
      // After this turn: a key's edit can end the steps while the document notifies its change.
      const persistence = bindings.persistence();
      queueMicrotask(() => persistence.resumeExternalUpdates());
    }
  };
  const busy = () => waiting !== null || drain !== null;

  /**
   * Anything edited, undone or redone elsewhere while steps wait or are queued gives them up: a
   * press is for the step it was made at, never another one.
   */
  const listen = (lease: MarkdownPersistenceLease) => {
    stopListening ??= lease.subscribeChanges((change: DocumentSourceChange) => {
      if (change.kind === "edit" || (change.kind !== "external" && !taking)) stop();
    });
  };

  /** Focus comes back to the editor only if it did not go elsewhere meanwhile. */
  const focusStayed = (controller: ScientMarkdownEditorView) => {
    const dom = controller.view?.dom;
    const { activeElement, body } = dom?.ownerDocument ?? document;
    return (
      activeElement === null || activeElement === body || dom?.contains(activeElement) === true
    );
  };

  /** Puts the step's selection in the view, in a nested field when it falls in one. */
  const restoreSelection = (
    controller: ScientMarkdownEditorView,
    selection: DocumentSelection | null,
    restoreFocus: boolean,
  ) => {
    const view = controller.view;
    if (view === null) return;
    // No line to align, so the anchor's scroller is not used.
    if (selection !== null)
      controller.applyViewAnchor(
        { selection: { anchor: selection.anchor, head: selection.head }, top: null },
        view.dom,
      );
    view.dispatch(
      view.state.tr
        .scrollIntoView()
        .setMeta(scientMarkdownTransactionOriginKey, "system")
        .setMeta("addToHistory", false),
    );
    // Back to the editor, or into the equation, code or caption field the caret is now in.
    if (restoreFocus) controller.focus();
  };

  /** Takes a planned step that Rendered is ready to show, and shows it. False when it cannot. */
  const take = (
    direction: RenderedHistoryDirection,
    plan: DocumentHistoryPlan,
    ready: Extract<ScientSourceUpdateOutcome, { kind: "ready" }>,
    restoreFocus: boolean,
  ): boolean => {
    const controller = bindings.controller();
    if (controller === null) return false;
    const lease = bindings.persistence();
    // A view holding an edit back, or showing other text, could not show the step: none is taken.
    const session = controller.session;
    if (
      session.pendingWriteback !== null ||
      session.session.draftSource !== lease.getSnapshot().draftSource
    )
      return false;
    // The document first, at the plan's version: a stale plan takes nothing (it is planned again).
    const options = { origin: "rendered", basedOnVersion: plan.basedOnVersion };
    taking = true;
    const outcome = direction === "undo" ? lease.undo(options) : lease.redo(options);
    taking = false;
    if (!outcome.applied) return false;
    // Then the view. Its observers, and the document's, may edit; neither makes the step undone.
    if (!controller.applyPreparedSourceUpdate(ready)) return true;
    const snapshot = lease.getSnapshot();
    // Equal text: only baseline, revision and conflict state follow, so nothing is parsed.
    // Newer text is the workspace's to bring in, as any change Rendered did not make.
    if (snapshot.draftSource === session.session.draftSource)
      controller.synchronizePersistence(snapshot);
    bindings.onShown(session.session.editVersion);
    restoreSelection(controller, outcome.selection, restoreFocus);
    return true;
  };

  /** The next queued press, in a task of its own. */
  const scheduleNext = () => {
    if (queue.length === 0) {
      stop();
      return;
    }
    listen(bindings.persistence());
    drain = setTimeout(() => {
      drain = null;
      const controller = bindings.controller();
      const next = queue.shift();
      if (
        next === undefined ||
        controller === null ||
        !bindings.isActive() ||
        controller.isComposing()
      ) {
        stop();
        return;
      }
      run(next, focusStayed(controller), 0);
    }, 0);
  };

  /** What a prepared step comes to: taken, handed to Source, planned again or given up. */
  const settle = (
    direction: RenderedHistoryDirection,
    plan: DocumentHistoryPlan,
    outcome: ScientSourceUpdateOutcome,
    restoreFocus: boolean,
    replans: number,
  ): boolean => {
    if (outcome.kind === "ready" && take(direction, plan, outcome, restoreFocus)) {
      scheduleNext();
      return true;
    }
    if (outcome.kind === "failed") {
      // Source takes this step; the presses after it are not carried over.
      stop();
      bindings.handOff(direction, plan.basedOnVersion);
      return true;
    }
    // Outdated: the document moved on outside this view (an edit here gives the steps up
    // before this runs), or the parse was cancelled. Planned again from the newest text.
    if (replans < MAX_REPLANS) return run(direction, restoreFocus, replans + 1);
    stop();
    return false;
  };

  /** Plans a step and takes it, now or once its parse is done. False when there is none. */
  const run = (
    direction: RenderedHistoryDirection,
    restoreFocus: boolean,
    replans: number,
  ): boolean => {
    const controller = bindings.controller();
    const lease = bindings.persistence();
    const plan = direction === "undo" ? lease.planUndo() : lease.planRedo();
    const shown = controller?.session.session.draftSource;
    // Active and holding nothing back, the view shows the accepted text the plan is made on.
    if (
      controller === null ||
      plan === null ||
      plan.basedOnVersion !== lease.getSnapshot().editVersion ||
      shown !== lease.getSnapshot().draftSource
    ) {
      stop();
      return false;
    }
    const prepared = controller.session.prepareSourceUpdate({
      previousSource: shown,
      source: applyExactSourcePatches(shown, plan.patches),
      patches: plan.patches.map(({ start, end, replacement }) => ({ start, end, replacement })),
      editVersion: plan.basedOnVersion + 1,
    });
    if (prepared.kind !== "pending")
      return settle(direction, plan, prepared, restoreFocus, replans);
    const parse = { cancel: prepared.cancel };
    waiting = parse;
    listen(lease);
    void prepared.ready.then((outcome) => {
      if (waiting !== parse) return;
      waiting = null;
      const current = bindings.controller();
      // The writer moved to the other view or is composing: the step is not taken under them.
      if (!bindings.isActive() || current === null || current.isComposing()) {
        stop();
        return;
      }
      settle(direction, plan, outcome, restoreFocus && focusStayed(current), replans);
    });
    return true;
  };

  const step = (direction: RenderedHistoryDirection): boolean => {
    const controller = bindings.controller();
    const view = controller?.view;
    if (!controller || !view || !bindings.isActive() || controller.isComposing()) return false;
    // An edit Rendered kept back never reached the document: undo takes it back here, and
    // nothing else moves until it is resolved.
    if (controller.session.pendingWriteback !== null)
      return direction === "undo" && controller.revertRefusedEdit();
    if (busy()) {
      if (queue.length < MAX_QUEUED_STEPS) queue.push(direction);
      return true;
    }
    return run(direction, view.dom.contains(view.dom.ownerDocument.activeElement), 0);
  };

  return {
    undo: () => step("undo"),
    redo: () => step("redo"),
    // A kept-back edit is always undoable, and nothing is redone over it.
    canUndo: () =>
      bindings.controller()?.session.pendingWriteback != null ||
      bindings.persistence().getSnapshot().canUndo,
    canRedo: () =>
      bindings.controller()?.session.pendingWriteback == null &&
      bindings.persistence().getSnapshot().canRedo,
    subscribe: (listener) => bindings.persistence().subscribe(listener),
    holdsOutsideChange: () => {
      if (!busy()) return false;
      outsideChangeHeld = true;
      return true;
    },
    dispose: stop,
  };
}

import {
  applyExactSourcePatches,
  type DocumentChangeOptions,
  type DocumentHistoryPlan,
  type DocumentSelection,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";

import { MarkdownLedgerRefusedError } from "../parsing/markdownLedgerWorker";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientMarkdownExternalHistory } from "../prosemirror/plugins";
import {
  minimalSourcePatch,
  scientMarkdownTransactionOriginKey,
  type ScientReadySourceUpdate,
  type ScientUserSourceChange,
} from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import type { RenderedUpdates, RenderedUpdateWork } from "./renderedUpdates";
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
  readonly updates: () => RenderedUpdates | null;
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
  /** Gives up waiting and queued steps; the document is left as it is. */
  dispose(): void;
}

/**
 * Presses kept while a step waits for its parse: about 3 s of a held key, half the history's
 * steps. Later ones are not taken. Queued steps run one per task, so input and painting go
 * between them.
 */
const MAX_QUEUED_STEPS = 100;

/**
 * Rendered's undo and redo in the document's one history (shared with Source). A step is planned,
 * prepared in Rendered and taken only once Rendered shows it; refused text goes to Source
 * (`handOff`). An edit, undo or redo made elsewhere while steps wait or are queued gives them up;
 * an outside change waits for them.
 */
export function renderedViewHistory(bindings: RenderedViewHistoryBindings): RenderedViewHistory {
  /** Presses not taken yet, in order; the first is the one being prepared. */
  let presses: RenderedHistoryDirection[] = [];
  /** The step the first press takes, on the text both the document and the view have. */
  let plan: DocumentHistoryPlan | null = null;
  /** A press was made with focus in the editor. */
  let hadFocus = false;
  let stopListening: (() => void) | null = null;
  /** The document is taking a step of ours. */
  let taking = false;
  /** The last press found a step to take. */
  let found = false;

  const clear = () => {
    presses = [];
    plan = null;
    hadFocus = false;
    stopListening?.();
    stopListening = null;
  };
  /** Gives up every press not taken; what was taken stays. */
  const stop = () => {
    clear();
    bindings.updates()?.stop("step");
  };

  /**
   * Anything edited, undone or redone elsewhere while steps wait or are queued gives them up, also
   * an edit held back because its text was refused: a press is for the step it was made at, never
   * another one.
   */
  const listen = () => {
    if (stopListening !== null) return;
    const lease = bindings.persistence();
    const stops = [
      lease.subscribeChanges((change) => {
        if (change.kind === "edit" || (change.kind !== "external" && !taking)) stop();
      }),
      lease.subscribe(() => {
        if (lease.getPendingInput() !== null) stop();
      }),
    ];
    stopListening = () => stops.forEach((unsubscribe) => unsubscribe());
  };

  /** The editor, unless the writer moved to the other view or is composing: no step then. */
  const steppable = () => {
    const controller = bindings.controller();
    return controller !== null && bindings.isActive() && !controller.isComposing()
      ? controller
      : null;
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

  /** Takes the planned step, which Rendered is ready to show, and shows it. False when it cannot. */
  const take = (controller: ScientMarkdownEditorView, ready: ScientReadySourceUpdate): boolean => {
    const lease = bindings.persistence();
    // A view holding an edit back, or showing other text, could not show the step: none is taken.
    const session = controller.session;
    if (
      plan === null ||
      session.pendingWriteback !== null ||
      session.session.draftSource !== lease.getSnapshot().draftSource
    )
      return false;
    const restoreFocus = hadFocus && focusStayed(controller);
    // The document first, at the plan's version: a stale plan takes nothing (it is planned again).
    const options = { origin: "rendered", basedOnVersion: plan.basedOnVersion };
    let outcome: ReturnType<MarkdownPersistenceLease["undo"]>;
    taking = true;
    try {
      outcome = presses[0] === "undo" ? lease.undo(options) : lease.redo(options);
    } finally {
      taking = false;
    }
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

  const work: RenderedUpdateWork = {
    // The writer who composes has moved on from the press.
    endsWhileComposing: true,
    round: () => {
      const controller = steppable();
      const lease = bindings.persistence();
      const { draftSource, editVersion } = lease.getSnapshot();
      plan = presses[0] === "undo" ? lease.planUndo() : lease.planRedo();
      // Active and holding nothing back, the view shows the accepted text the plan is made on.
      if (
        controller === null ||
        plan === null ||
        plan.basedOnVersion !== editVersion ||
        controller.session.session.draftSource !== draftSource
      )
        return null;
      found = true;
      return {
        previousSource: draftSource,
        source: applyExactSourcePatches(draftSource, plan.patches),
        patches: plan.patches.map(({ start, end, replacement }) => ({ start, end, replacement })),
        editVersion: editVersion + 1,
      };
    },
    show: (ready) => {
      const controller = steppable();
      if (controller === null) return "done";
      if (!take(controller, ready)) return "again";
      presses.shift();
      // The next press in a task of its own, so input and painting go between them.
      return presses.length > 0 ? "next" : "done";
    },
    ended: (error) => {
      const [direction] = presses;
      const planned = plan;
      clear();
      // Source takes this step; the presses after it are not carried over.
      if (error instanceof MarkdownLedgerRefusedError && direction && planned && steppable())
        bindings.handOff(direction, planned.basedOnVersion);
    },
  };

  const step = (direction: RenderedHistoryDirection): boolean => {
    const controller = steppable();
    const updates = bindings.updates();
    const view = controller?.view;
    if (!controller || !updates || !view) return false;
    // An edit Rendered kept back never reached the document: undo takes it back here, and
    // nothing else moves until it is resolved.
    if (controller.session.pendingWriteback !== null)
      return direction === "undo" && controller.revertRefusedEdit();
    // Not caught up with the document yet, the view cannot show which step the press is for.
    if (updates.has("document")) return false;
    hadFocus ||= view.dom.contains(view.dom.ownerDocument.activeElement);
    if (updates.has("step")) {
      if (presses.length <= MAX_QUEUED_STEPS) presses.push(direction);
      return true;
    }
    presses = [direction];
    found = false;
    updates.run("step", work);
    if (updates.has("step")) listen();
    return found;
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
    dispose: stop,
  };
}

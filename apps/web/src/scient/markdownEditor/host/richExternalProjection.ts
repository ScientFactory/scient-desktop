import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";
import type { Node as ProseMirrorNode } from "prosemirror-model";

import { MarkdownLedgerRefusedError } from "../parsing/markdownLedgerWorker";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientReadySourceUpdate } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";

/** An outdated parse asks again after this: its parse is kept, so the next round is quick. */
const RETRY_DELAY_MS = 100;
/**
 * A parse another preparation cancelled is tried again, each time waiting twice as long, up to
 * this: the change is still shown, and nothing keeps parsing against what cancels it.
 */
const MAX_CANCELLED_DELAY_MS = 5_000;
/** While composing or catching up, the document is asked again at least this often. */
const RECHECK_MS = 1_000;

/** One outside change, prepared against one editor document. */
interface PreparedKey {
  readonly previousSource: string;
  readonly source: string;
  readonly editVersion: number;
  readonly mode: string;
  readonly doc: ProseMirrorNode;
}

type Prepared =
  | { readonly kind: "pending"; readonly cancel: () => void }
  | { readonly kind: "ready"; readonly key: PreparedKey; readonly update: ScientReadySourceUpdate }
  | { readonly kind: "failed"; readonly key: PreparedKey; readonly reason: string };

function keyOf(controller: ScientMarkdownEditorView, update: MarkdownExternalUpdate): PreparedKey {
  return {
    previousSource: update.previousSource,
    source: update.source,
    editVersion: update.editVersion,
    mode: controller.session.session.mode,
    doc: controller.session.state.doc,
  };
}

function sameKey(left: PreparedKey, right: PreparedKey): boolean {
  return (
    left.doc === right.doc &&
    left.editVersion === right.editVersion &&
    left.mode === right.mode &&
    left.previousSource === right.previousSource &&
    left.source === right.source
  );
}

/**
 * One editor's outside-change work, shared by every registration on it: one parse at a time,
 * and a retry asks the document again through whichever registrations are still attached.
 */
interface EditorSlot {
  prepared: Prepared | null;
  /** Parses in a row cancelled by something else while the editor did not change. */
  cancellations: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Each attached registration's request that its document read the file again. */
  readonly resumers: Set<() => void>;
}

const slots = new WeakMap<ScientMarkdownEditorView, EditorSlot>();
/** Each registration applies what the document takes; the first one changes the view. */
const shownUpdates = new WeakSet<ScientReadySourceUpdate>();

function resumeLater(slot: EditorSlot, delay: number): void {
  if (slot.resumers.size === 0) return;
  if (delay === 0) {
    // Sooner than any waiting retry, which it replaces.
    if (slot.timer !== null) clearTimeout(slot.timer);
    slot.timer = null;
    for (const resume of slot.resumers) resume();
    return;
  }
  if (slot.timer !== null) return;
  slot.timer = setTimeout(() => {
    slot.timer = null;
    for (const resume of slot.resumers) resume();
  }, delay);
}

/**
 * Outside changes wait while Rendered catches up, a worker parses the file, or the writer's undo
 * or redo waits for its parse (`historyHoldsChanges`, which asks the document again after). Read
 * the file again before applying the result. On refusal, paired views hand off to Source
 * through `onRefused`. An unpaired view returns `null` for ordinary conflict handling.
 */
export function registerRichExternalProjection(
  controller: ScientMarkdownEditorView,
  persistence: MarkdownPersistenceLease,
  onShown: (editVersion: number) => void,
  onRefused?: (error: MarkdownLedgerRefusedError) => void,
  historyHoldsChanges?: () => boolean,
): () => void {
  let slot = slots.get(controller);
  if (slot === undefined) {
    slot = { prepared: null, cancellations: 0, timer: null, resumers: new Set() };
    slots.set(controller, slot);
  }
  const shared = slot;
  let detached = false;
  let waitingForComposition = false;
  const resume = () => persistence.resumeExternalUpdates();
  shared.resumers.add(resume);

  const showReady = (update: MarkdownExternalUpdate, ready: ScientReadySourceUpdate) => () => {
    if (shared.prepared?.kind === "ready" && shared.prepared.update === ready)
      shared.prepared = null;
    if (!shownUpdates.has(ready)) {
      // Thrown: the coordinator keeps both texts and handles it as an update the view cannot show.
      if (!controller.applyPreparedSourceUpdate(ready, { patches: update.patches }))
        throw new Error("The Rendered view changed before the outside change could be shown.");
      shownUpdates.add(ready);
      shared.cancellations = 0;
    }
    onShown(update.editVersion);
  };

  const unsubscribeComposition = controller.onCompositionSettled(() => {
    if (!waitingForComposition) return;
    waitingForComposition = false;
    resumeLater(shared, 0);
  });

  let refused = false;
  const refuse = (reason: string) => {
    if (onRefused === undefined) return null;
    if (!refused) {
      refused = true;
      // After this round: Source takes the document and asks again with its own projection.
      const error = new MarkdownLedgerRefusedError(reason);
      queueMicrotask(() => {
        if (!detached) onRefused(error);
      });
    }
    return "defer" as const;
  };

  const unregister = persistence.registerExternalProjection((update) => {
    if (detached) return null;
    // The writer's step goes first: a parse for this change would cancel the step's.
    if (historyHoldsChanges?.() === true) return "defer";
    if (controller.isComposing()) {
      waitingForComposition = true;
      // Recheck even if the browser removes a composing field without a final event.
      resumeLater(shared, RECHECK_MS);
      return "defer";
    }
    if (
      controller.session.session.draftSource !== update.previousSource &&
      controller.session.pendingWriteback === null
    ) {
      // Catching up with the document (a long parse in the worker): it resumes the document once
      // it shows it. Rechecked in case nothing does.
      resumeLater(shared, RECHECK_MS);
      return "defer";
    }
    const current = shared.prepared;
    // Its outcome asks the document again; even a parse of older text helps the next round.
    if (current?.kind === "pending") return "defer";
    const key = keyOf(controller, update);
    if (current !== null && sameKey(current.key, key))
      return current.kind === "ready" ? showReady(update, current.update) : refuse(current.reason);
    shared.prepared = null;
    const result = controller.session.prepareSourceUpdate(update);
    if (result.kind === "ready") {
      // Kept until shown: every registration is asked in one round and applies this one.
      shared.prepared = { kind: "ready", key, update: result };
      return showReady(update, result);
    }
    if (result.kind === "failed") {
      shared.prepared = { kind: "failed", key, reason: result.reason };
      return refuse(result.reason);
    }
    if (result.kind !== "pending") return null;
    const pending: Prepared = { kind: "pending", cancel: () => result.cancel() };
    shared.prepared = pending;
    void result.ready.then((outcome) => {
      if (shared.prepared !== pending) return;
      if (outcome.kind === "ready" || outcome.kind === "failed") {
        shared.prepared =
          outcome.kind === "ready"
            ? { kind: "ready", key, update: outcome }
            : { kind: "failed", key, reason: outcome.reason };
        resumeLater(shared, 0);
      } else if (outcome.kind === "stale") {
        // The writer edited during the parse; the session kept the parse for the next round.
        shared.prepared = null;
        shared.cancellations = 0;
        resumeLater(shared, RETRY_DELAY_MS);
      } else {
        // Cancelled by another preparation: never a refusal, asked again later.
        shared.prepared = null;
        shared.cancellations += 1;
        resumeLater(
          shared,
          Math.min(RETRY_DELAY_MS * 2 ** (shared.cancellations - 1), MAX_CANCELLED_DELAY_MS),
        );
      }
    });
    return "defer";
  });

  return () => {
    if (detached) return;
    detached = true;
    shared.resumers.delete(resume);
    if (shared.resumers.size === 0) {
      if (shared.timer !== null) clearTimeout(shared.timer);
      shared.timer = null;
      if (shared.prepared?.kind === "pending") shared.prepared.cancel();
      shared.prepared = null;
    }
    unsubscribeComposition();
    // Unregistering resumes the document if it was waiting on this view.
    unregister();
  };
}

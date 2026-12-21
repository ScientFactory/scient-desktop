import type { MarkdownExternalUpdate } from "@scientfactory/scient-markdown";
import type { Node as ProseMirrorNode } from "prosemirror-model";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientReadySourceUpdate } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";

/** An outdated parse asks again after this: its parse is kept, so the next round is quick. */
const RETRY_DELAY_MS = 100;
/** A parse something else cancelled, with the editor unchanged, is tried this often at most. */
const CANCELLED_ATTEMPTS = 3;
/** While composing, the document is asked again at least this often. */
const COMPOSITION_RECHECK_MS = 1_000;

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
  | { readonly kind: "failed"; readonly key: PreparedKey };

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
 * Shows outside changes in Rendered without a whole parse on the main thread: a long one is parsed
 * in the worker while the document waits, then shown when the document reads the file again.
 * Refused text gets `null`, so the document keeps its usual handling.
 */
export function registerRichExternalProjection(
  controller: ScientMarkdownEditorView,
  persistence: MarkdownPersistenceLease,
  onShown: (editVersion: number) => void,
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

  const unregister = persistence.registerExternalProjection((update) => {
    if (detached) return null;
    if (controller.isComposing()) {
      waitingForComposition = true;
      // Recheck even if the browser removes a composing field without a final event.
      resumeLater(shared, COMPOSITION_RECHECK_MS);
      return "defer";
    }
    const current = shared.prepared;
    // Its outcome asks the document again; even a parse of older text helps the next round.
    if (current?.kind === "pending") return "defer";
    const key = keyOf(controller, update);
    if (current !== null && sameKey(current.key, key))
      return current.kind === "ready" ? showReady(update, current.update) : null;
    shared.prepared = null;
    const result = controller.session.prepareSourceUpdate(update);
    if (result.kind === "ready") {
      // Kept until shown: every registration is asked in one round and applies this one.
      shared.prepared = { kind: "ready", key, update: result };
      return showReady(update, result);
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
            : { kind: "failed", key };
        resumeLater(shared, 0);
      } else if (outcome.kind === "stale") {
        // The writer edited during the parse; the session kept the parse for the next round.
        shared.prepared = null;
        shared.cancellations = 0;
        resumeLater(shared, RETRY_DELAY_MS);
      } else {
        // Cancelled by someone else with nothing edited: try again a few times, then give up.
        shared.cancellations += 1;
        shared.prepared =
          shared.cancellations < CANCELLED_ATTEMPTS ? null : { kind: "failed", key };
        resumeLater(shared, RETRY_DELAY_MS * 2 ** (shared.cancellations - 1));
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

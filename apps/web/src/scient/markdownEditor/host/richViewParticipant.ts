import { sourceStringChange } from "@scientfactory/scient-document";

import { MarkdownLedgerRefusedError } from "../parsing/markdownLedgerWorker";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientSourceUpdateOutcome } from "../prosemirror/session";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { viewCatchUpPatches } from "./viewCatchUp";
import type {
  MarkdownViewParticipant,
  MarkdownViewPreparation,
  MarkdownViewTarget,
} from "./markdownViewSwitch";

/** The nearest scrolling ancestor of the rich document. */
function scroller(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

/** `offset` in `before`, moved past one edit that made `after`. */
function mapSourceOffset(offset: number, before: string, after: string): number {
  if (before === after) return offset;
  const change = sourceStringChange(before, after);
  if (offset <= change.start) return offset;
  if (offset >= change.end) return offset + change.afterEnd - change.end;
  return change.afterEnd;
}

/**
 * Brings a dormant rich view to `target`, keeping its blocks and undo; a long whole parse runs in
 * the worker, never on the main thread. Rejects when the parser refuses the text. False when
 * other work outdated or cancelled it: the switch prepares the newest version or offers Retry,
 * and the other view keeps input. The session keeps an outdated parse, so that is quick.
 */
function prepareRichView(
  controller: ScientMarkdownEditorView,
  persistence: MarkdownPersistenceLease,
  target: MarkdownViewTarget,
  shownVersion: number,
  signal?: AbortSignal,
): MarkdownViewPreparation {
  const finish = () => {
    const snapshot = persistence.getSnapshot();
    // Baseline, revision and conflict state follow; the source is already equal, so no reparse.
    if (snapshot.editVersion === target.editVersion) controller.synchronizePersistence(snapshot);
    return controller.session.session.draftSource === target.source;
  };
  if (signal?.aborted || controller.session.pendingWriteback !== null) return false;
  const shown = controller.session.session.draftSource;
  if (shown === target.source) return finish();
  const result = controller.session.prepareSourceUpdate({
    previousSource: shown,
    source: target.source,
    patches: viewCatchUpPatches(persistence, shown, shownVersion, target),
    editVersion: target.editVersion,
  });
  const settle = (outcome: ScientSourceUpdateOutcome): boolean => {
    if (outcome.kind === "failed") throw new MarkdownLedgerRefusedError(outcome.reason);
    return outcome.kind === "ready" && controller.applyPreparedSourceUpdate(outcome) && finish();
  };
  if (result.kind !== "pending") return settle(result);
  signal?.addEventListener("abort", result.cancel, { once: true });
  return result.ready
    .then(settle)
    .finally(() => signal?.removeEventListener("abort", result.cancel));
}

interface RichViewParticipantBindings {
  readonly controller: ScientMarkdownEditorView;
  readonly persistence: () => MarkdownPersistenceLease;
  /** The accepted version the view last showed. */
  readonly shownVersion: () => number;
  /** Records the version the view now shows, for its own edit and projection checks. */
  readonly onShown: (version: number) => void;
  readonly canEdit: () => boolean;
}

export function richViewParticipant(
  bindings: RichViewParticipantBindings,
): MarkdownViewParticipant {
  const { controller } = bindings;
  const viewport = () => {
    const dom = controller.view?.dom;
    return dom ? scroller(dom) : null;
  };
  return {
    // Nested fields write each input to the document as it happens; only a composition is left,
    // and the switch waits for it.
    isComposing: () => controller.isComposing(),
    holdReason: () => controller.session.pendingWriteback?.message ?? null,
    // Also while the view holds a refused edit: that edit stays, on the version it was made on, and
    // only this view can correct it or take it back.
    shownVersion: () => {
      const snapshot = bindings.persistence().getSnapshot();
      return controller.session.session.draftSource === snapshot.draftSource
        ? snapshot.editVersion
        : null;
    },
    prepare: (target, signal) => {
      const shown = (ready: boolean) => {
        if (ready) bindings.onShown(target.editVersion);
        return ready;
      };
      const prepared = prepareRichView(
        controller,
        bindings.persistence(),
        target,
        bindings.shownVersion(),
        signal,
      );
      return typeof prepared === "boolean" ? shown(prepared) : prepared.then(shown);
    },
    captureAnchor: () => {
      const element = viewport();
      return element ? controller.captureViewAnchor(element) : null;
    },
    activate: (anchor, options) => {
      const snapshot = bindings.persistence().getSnapshot();
      // The text may have gone back to what this view shows (nothing to prepare): it takes the
      // accepted document's version and baseline too.
      if (controller.session.session.draftSource === snapshot.draftSource) {
        bindings.onShown(snapshot.editVersion);
        controller.synchronizePersistence(snapshot);
      }
      // Changes nothing when the mode is the same (a switch must not restyle the document).
      controller.setMode(snapshot.editingBlocked || !bindings.canEdit() ? "read" : "write");
      const element = viewport();
      // Images that finished uploading while hidden go in on `setActive(true)`. The caret is
      // placed first, in the text Source showed, so that insertion moves it like any edit.
      if (anchor?.selection && element !== null)
        controller.applyViewAnchor({ selection: anchor.selection, top: null }, element);
      const before = controller.session.session.draftSource;
      controller.setActive(true);
      // Scrolling needs the shown view; its line is moved past what went in. A caret the writer
      // could see stays in view.
      if ((anchor?.top || anchor?.caretVisible) && element !== null) {
        const after = controller.session.session.draftSource;
        const top = anchor.top && {
          ...anchor.top,
          sourceOffset: mapSourceOffset(anchor.top.sourceOffset, before, after),
        };
        controller.applyViewAnchor(
          { selection: null, top, caretVisible: anchor.caretVisible === true },
          element,
        );
      }
      if (options.focus !== false) controller.focus();
    },
    // Takes no input, builds no lazy presentation and publishes nothing until shown again.
    deactivate: () => controller.setActive(false),
    focus: () => {
      controller.focus();
    },
  };
}

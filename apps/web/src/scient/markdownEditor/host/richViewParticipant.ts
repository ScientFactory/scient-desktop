import { sourceStringChange } from "@scientfactory/scient-document";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import type { MarkdownViewParticipant } from "./markdownViewSwitch";
import type { RichCatchUp } from "./richCatchUp";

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

interface RichViewParticipantBindings {
  readonly controller: ScientMarkdownEditorView;
  readonly catchUp: RichCatchUp;
  readonly persistence: () => MarkdownPersistenceLease;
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
    // Keeps its blocks and undo; a long whole parse runs in the worker.
    prepare: (_target, signal) => bindings.catchUp.prepare(signal),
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
